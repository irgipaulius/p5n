package scraper

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/irgipaulius/cogs/pkg/jobs"
	"github.com/irgipaulius/p5n/backend/internal/landmask"
	"github.com/irgipaulius/p5n/backend/internal/spiral"
	"github.com/irgipaulius/p5n/backend/internal/store"
)

const filterURL = "https://guest.park4night.com/services/V4.1/lieuxGetFilter.php"

type Runner struct {
	Store    *store.Store
	Client   *http.Client
	Interval time.Duration
}

func (r *Runner) Start(ctx context.Context) {
	if r.Client == nil {
		r.Client = &http.Client{Timeout: 25 * time.Second}
	}
	if r.Interval <= 0 {
		r.Interval = 2 * time.Second
	}
	jobs.Expect("scrape", 2*time.Minute)
	go func() {
		time.Sleep(3 * time.Second)
		for {
			select {
			case <-ctx.Done():
				return
			default:
			}
			wait, err := r.tick(ctx)
			jobs.Report("scrape", err)
			if err != nil {
				log.Printf("scraper: %v", err)
				wait = 30 * time.Second
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
		}
	}()
}

func (r *Runner) tick(ctx context.Context) (time.Duration, error) {
	pol, err := r.Store.Policy(ctx)
	if err != nil {
		return 0, err
	}
	if !pol.Enabled {
		return 15 * time.Second, nil
	}
	cur, err := r.Store.Cursor(ctx)
	if err != nil {
		return 0, err
	}
	origin := spiral.Point{Lat: pol.OriginLat, Lng: pol.OriginLng}
	state := spiral.State{RKm: cur.RKm, Theta: cur.Theta, StepKm: cur.StepKm}
	point := spiral.Position(state, origin)
	sp := spiral.Policy{RMax: pol.RMax, Cap: pol.Cap}

	if !landmask.NearLand(point.Lat, point.Lng) {
		learned := state.StepKm
		hop := learned
		if hop <= 0 || hop > spiral.OceanStepKm {
			hop = spiral.OceanStepKm
		}
		state.StepKm = hop
		_, next, ok := spiral.Advance(state, origin, sp)
		if !ok {
			cur.Lap++
			cur.RKm, cur.Theta = 0, 0
			return time.Duration(pol.DelayMs) * time.Millisecond, r.Store.SaveCursor(ctx, cur)
		}
		if learned > 0 {
			next.StepKm = learned
		}
		cur.RKm, cur.Theta, cur.StepKm = next.RKm, next.Theta, next.StepKm
		return 20 * time.Millisecond, r.Store.SaveCursor(ctx, cur)
	}

	if disk, inside, err := r.Store.ContainingProbe(ctx, point.Lat, point.Lng); err != nil {
		return 0, err
	} else if inside {
		hop := spiral.ExitDistance(point, spiral.Point{Lat: disk.Lat, Lng: disk.Lng}, disk.CoverKm, state.Theta+math.Pi/2)
		state.StepKm = hop
		_, next, ok := spiral.Advance(state, origin, sp)
		if !ok {
			cur.Lap++
			cur.RKm, cur.Theta = 0, 0
			return time.Duration(pol.DelayMs) * time.Millisecond, r.Store.SaveCursor(ctx, cur)
		}
		cur.RKm, cur.Theta, cur.StepKm = next.RKm, next.Theta, next.StepKm
		return 20 * time.Millisecond, r.Store.SaveCursor(ctx, cur)
	}

	hits, err := r.probe(ctx, point)
	if err != nil {
		return 0, err
	}
	next, ok := spiral.NextState(state, origin, hits, sp)
	if !ok {
		cur.Lap++
		cur.RKm, cur.Theta = 0, 0
		return time.Duration(pol.DelayMs) * time.Millisecond, r.Store.SaveCursor(ctx, cur)
	}
	fresh := 0
	for _, h := range hits {
		if h.Fresh {
			fresh++
		}
	}
	radius, _ := spiral.Coverage(point, hits, pol.Cap)
	if err := r.Store.AddProbe(ctx, point.Lat, point.Lng, len(hits), fresh, next.StepKm, radius); err != nil {
		return 0, err
	}
	cur.RKm, cur.Theta, cur.StepKm = next.RKm, next.Theta, next.StepKm
	if err := r.Store.SaveCursor(ctx, cur); err != nil {
		return 0, err
	}
	log.Printf("scraper: %.4f,%.4f wire=%d new=%d cover=%.1fkm step=%.1fkm r=%.0f", point.Lat, point.Lng, len(hits), fresh, radius, cur.StepKm, cur.RKm)
	return time.Duration(pol.DelayMs) * time.Millisecond, nil
}

func (r *Runner) probe(ctx context.Context, p spiral.Point) ([]spiral.Hit, error) {
	u := fmt.Sprintf("%s?latitude=%.6f&longitude=%.6f", filterURL, p.Lat, p.Lng)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "p5n-cogs/0.1")
	resp, err := r.Client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("park4night %s", resp.Status)
	}
	var parsed struct {
		Lieux []map[string]any `json:"lieux"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	hits := make([]spiral.Hit, 0, len(parsed.Lieux))
	for _, row := range parsed.Lieux {
		place, raw := mapPlace(row)
		if place.ID == "" {
			continue
		}
		isNew, err := r.Store.Upsert(ctx, place, raw)
		if err != nil {
			return hits, err
		}
		hits = append(hits, spiral.Hit{Lat: place.Lat, Lng: place.Lng, Fresh: isNew})
	}
	return hits, nil
}

func mapPlace(row map[string]any) (store.Place, string) {
	raw, _ := json.Marshal(row)
	id := fmt.Sprint(row["id"])
	if id == "" || id == "<nil>" {
		return store.Place{}, ""
	}
	lat := num(row["latitude"])
	lng := num(row["longitude"])
	name, _ := row["name"].(string)
	if name == "" {
		name, _ = row["titre"].(string)
	}
	city, _ := row["ville"].(string)
	country, _ := row["pays"].(string)
	typ := "3"
	if c, ok := row["code"].(string); ok && c != "" {
		typ = c
	}
	var rating *float64
	if v := num(row["note_moyenne"]); v > 0 {
		rating = &v
	}
	return store.Place{
		ID: id, Lat: lat, Lng: lng, Type: typ, Rating: rating,
		Reviews: int(num(row["nb_commentaires"])),
		Name:    name, City: city, Country: country,
	}, string(raw)
}

func num(v any) float64 {
	switch t := v.(type) {
	case float64:
		return t
	case string:
		f, _ := strconv.ParseFloat(t, 64)
		return f
	default:
		return 0
	}
}
