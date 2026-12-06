// Package overlays publishes map overlay data (EV chargers today, other layers later)
// as small per-area JSON snapshots in R2. The map Worker reads them on a tile miss.
//
// Adding a snapshot source: write one file with a type that implements Ingester,
// then add it to Registry. Each feature is already in the common shape the Worker
// serves, so the Worker needs only one registration line for the new source.
package overlays

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/aws/smithy-go"
)

// ChunkZoom is the web-mercator zoom of one snapshot chunk file.
// A zoom-8 chunk is about 150 km across: small to parse, few files per country.
const ChunkZoom = 8

// Feature is the common overlay shape shared with the Worker (shared/overlays.ts).
type Feature struct {
	ID      string         `json:"id"`
	Source  string         `json:"source"`
	Lat     float64        `json:"lat"`
	Lng     float64        `json:"lng"`
	Title   string         `json:"title"`
	URL     string         `json:"url,omitempty"`
	Updated string         `json:"updated,omitempty"`
	Country string         `json:"country,omitempty"`
	Props   map[string]any `json:"props"`
}

// Ingester downloads one source and returns its features.
type Ingester interface {
	// Name is the source id and the R2 prefix, e.g. "es-official-chargers".
	Name() string
	// MaxAge is how old a published snapshot may get before it is rebuilt.
	MaxAge() time.Duration
	Fetch(ctx context.Context) ([]Feature, error)
}

// Registry lists every snapshot source the backend refreshes.
var Registry = []Ingester{ESOfficialChargers{}}

// Manifest is written last, so the Worker never sees a half-written snapshot as complete.
type Manifest struct {
	Source    string   `json:"source"`
	BuiltAt   string   `json:"built_at"`
	Count     int      `json:"count"`
	ChunkZoom int      `json:"chunk_zoom"`
	Chunks    []string `json:"chunks"`
}

// Bucket is the slice of the R2 client this package needs.
type Bucket interface {
	GetBytes(ctx context.Context, key string) ([]byte, error)
	PutBytes(ctx context.Context, key string, body []byte, contentType string) error
}

func ManifestKey(source string) string { return fmt.Sprintf("overlays/%s/manifest.json", source) }

func ChunkKey(source, chunk string) string {
	return fmt.Sprintf("overlays/%s/%d/%s.json", source, ChunkZoom, chunk)
}

// ChunkOf returns "x/y" of the zoom-8 tile that contains the point.
func ChunkOf(lat, lng float64) string {
	n := math.Exp2(ChunkZoom)
	x := int(math.Floor((lng + 180) / 360 * n))
	lat = math.Max(-85.05112878, math.Min(85.05112878, lat))
	rad := lat * math.Pi / 180
	y := int(math.Floor((1 - math.Log(math.Tan(rad)+1/math.Cos(rad))/math.Pi) / 2 * n))
	max := int(n) - 1
	x = min(max, maxInt(0, x))
	y = min(max, maxInt(0, y))
	return fmt.Sprintf("%d/%d", x, y)
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// Chunk groups features by zoom-8 tile.
func Chunk(features []Feature) map[string][]Feature {
	out := map[string][]Feature{}
	for _, f := range features {
		key := ChunkOf(f.Lat, f.Lng)
		out[key] = append(out[key], f)
	}
	return out
}

// ErrNotFound lets test buckets report a missing key.
var ErrNotFound = errors.New("not found")

func isNotFound(err error) bool {
	if errors.Is(err, ErrNotFound) {
		return true
	}
	var ae smithy.APIError
	return errors.As(err, &ae) && (ae.ErrorCode() == "NoSuchKey" || ae.ErrorCode() == "NotFound")
}

// ReadManifest returns nil, nil when the source was never published (or the manifest is unreadable).
func ReadManifest(ctx context.Context, b Bucket, source string) (*Manifest, error) {
	body, err := b.GetBytes(ctx, ManifestKey(source))
	if err != nil {
		if isNotFound(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read manifest: %w", err)
	}
	var m Manifest
	if err := json.Unmarshal(body, &m); err != nil {
		return nil, nil
	}
	return &m, nil
}

// Publish writes every chunk, empties chunks that were in the previous snapshot but
// are gone now (so R2 holds a bounded, self-cleaning set), then writes the manifest.
func Publish(ctx context.Context, b Bucket, source string, features []Feature, now time.Time) (*Manifest, error) {
	prev, err := ReadManifest(ctx, b, source)
	if err != nil {
		return nil, err
	}
	chunks := Chunk(features)
	keys := make([]string, 0, len(chunks))
	for k := range chunks {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		body, err := json.Marshal(chunks[k])
		if err != nil {
			return nil, err
		}
		if err := b.PutBytes(ctx, ChunkKey(source, k), body, "application/json"); err != nil {
			return nil, fmt.Errorf("put chunk %s: %w", k, err)
		}
	}
	if prev != nil {
		for _, k := range prev.Chunks {
			if _, ok := chunks[k]; ok {
				continue
			}
			if err := b.PutBytes(ctx, ChunkKey(source, k), []byte("[]"), "application/json"); err != nil {
				return nil, fmt.Errorf("empty chunk %s: %w", k, err)
			}
		}
	}
	m := &Manifest{Source: source, BuiltAt: now.UTC().Format(time.RFC3339), Count: len(features), ChunkZoom: ChunkZoom, Chunks: keys}
	body, err := json.Marshal(m)
	if err != nil {
		return nil, err
	}
	if err := b.PutBytes(ctx, ManifestKey(source), body, "application/json"); err != nil {
		return nil, fmt.Errorf("put manifest: %w", err)
	}
	return m, nil
}

// Due reports whether a source needs rebuilding.
func Due(m *Manifest, maxAge time.Duration, now time.Time) bool {
	if m == nil {
		return true
	}
	built, err := time.Parse(time.RFC3339, m.BuiltAt)
	if err != nil {
		return true
	}
	return now.Sub(built) >= maxAge
}

// RefreshDue rebuilds every registered source whose snapshot is missing or too old.
func RefreshDue(ctx context.Context, b Bucket, ingesters []Ingester, now func() time.Time) error {
	var firstErr error
	for _, in := range ingesters {
		m, err := ReadManifest(ctx, b, in.Name())
		if err != nil {
			if firstErr == nil {
				firstErr = fmt.Errorf("%s: %w", in.Name(), err)
			}
			continue
		}
		if !Due(m, in.MaxAge(), now()) {
			continue
		}
		features, err := in.Fetch(ctx)
		if err == nil && len(features) == 0 {
			err = errors.New("no features, keeping the previous snapshot")
		}
		if err == nil {
			_, err = Publish(ctx, b, in.Name(), features, now())
		}
		if err != nil && firstErr == nil {
			firstErr = fmt.Errorf("%s: %w", in.Name(), err)
		}
	}
	return firstErr
}
