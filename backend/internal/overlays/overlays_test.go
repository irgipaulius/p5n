package overlays

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"testing"
	"time"
)

type memBucket struct {
	objs   map[string][]byte
	getErr error
}

func newMem() *memBucket { return &memBucket{objs: map[string][]byte{}} }

func (m *memBucket) GetBytes(_ context.Context, key string) ([]byte, error) {
	if m.getErr != nil {
		return nil, m.getErr
	}
	b, ok := m.objs[key]
	if !ok {
		return nil, ErrNotFound
	}
	return b, nil
}

func (m *memBucket) PutBytes(_ context.Context, key string, body []byte, _ string) error {
	m.objs[key] = append([]byte(nil), body...)
	return nil
}

func parseSample(t *testing.T) []Feature {
	t.Helper()
	f, err := os.Open("testdata/electrolineras-sample.xml")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	feats, err := ParseESOfficialChargers(f)
	if err != nil {
		t.Fatal(err)
	}
	return feats
}

func TestParseKeepsType2SitesInCommonShape(t *testing.T) {
	feats := parseSample(t)
	if len(feats) != 3 {
		t.Fatalf("want 3 sites (Type 2 and CCS-only), got %d", len(feats))
	}
	a := feats[0]
	if a.ID != "es-official-chargers:2024001845" || a.Source != "es-official-chargers" || a.Country != "ES" {
		t.Fatalf("identity: %+v", a)
	}
	if a.Lat != 37.33838 || a.Lng != -5.8509 || a.Updated != "2025-04-07" || a.URL != "" {
		t.Fatalf("location/date: %+v", a)
	}
	if a.Title != "Iberdrola · Duquesa De Talavera" {
		t.Fatalf("code-like name should become operator · street, got %q", a.Title)
	}
	want := map[string]any{
		"connectors": 2, "access": "Public",
		"plugs": []map[string]any{{"id": "type2-socket", "n": 2, "kw": 22.0}},
		"kw": 22.0,
		"operator": "Iberdrola", "address": "Duquesa De Talavera, 56, Alcalá de Guadaíra",
		"pay": []string{"App", "RFID card"}, "hours": "Mon–Fri 09:00–21:30 · closed Sat–Sun",
		"title_generated": true,
	}
	if !reflect.DeepEqual(a.Props, want) {
		t.Fatalf("props\n got %#v\nwant %#v", a.Props, want)
	}
	b := feats[1]
	if b.Title != "Hiper Norte" || b.Props["operator"] != "Zunder" || b.Props["hours"] != "24/7" || b.Props["kw"] != 43.0 || b.Props["connectors"] != 1 {
		t.Fatalf("second site: %+v", b)
	}
	if !reflect.DeepEqual(b.Props["plugs"], []map[string]any{
		{"id": "type2-tethered", "n": 1, "kw": 43.0},
		{"id": "ccs2", "n": 1, "kw": 150.0},
	}) || !reflect.DeepEqual(b.Props["pay"], []string{"Bank card"}) {
		t.Fatalf("plugs/pay: %+v", b.Props)
	}
	c := feats[2]
	if c.ID != "es-official-chargers:2024000001" || c.Props["connectors"] != 0 || c.Props["kw"] != 50.0 {
		t.Fatalf("CCS-only site: %+v", c)
	}
	if !reflect.DeepEqual(c.Props["plugs"], []map[string]any{{"id": "ccs2", "n": 1, "kw": 50.0}}) {
		t.Fatalf("CCS-only plugs: %+v", c.Props["plugs"])
	}
}

func TestFormatHours(t *testing.T) {
	cases := map[string]string{
		"Lunes (00:00 - 23:59) Martes (00:00 - 23:59) Miercoles (00:00 - 23:59) Jueves (00:00 - 23:59) Viernes (00:00 - 23:59) Sabado (00:00 - 23:59) Domingo (00:00 - 23:59)": "24/7",
		"Domingo (00:00 - 00:00) Lunes (00:00 - 00:00) Martes (00:00 - 00:00) Miercoles (00:00 - 00:00) Jueves (00:00 - 00:00) Viernes (00:00 - 00:00) Sabado (00:00 - 00:00)": "24/7",
		"Sabado (10:00 - 14:00) Lunes (08:00 - 20:00) Martes (08:00 - 20:00)":                                                                                                  "Mon–Tue 08:00–20:00, Sat 10:00–14:00 · closed Wed–Fri, Sun",
		"": "",
	}
	for in, want := range cases {
		if got := FormatHours(in); got != want {
			t.Errorf("FormatHours(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestCleanOperatorAndTitle(t *testing.T) {
	ops := map[string]string{
		"IBERDROLA CLIENTES S.A.U":            "Iberdrola",
		"(ZUNDER) Grupo Easycharger SA":       "Zunder",
		"Repsol Soluciones Energéticas, S.A.": "Repsol",
		"Endesa X Way, S.L.":                  "Endesa X Way",
	}
	for in, want := range ops {
		if got := cleanOperator(in); got != want {
			t.Errorf("cleanOperator(%q) = %q, want %q", in, got, want)
		}
	}
	if got, gen := siteTitle("SMAP_Plaça Major_6", "Emaya", "Plaça Major, Palma"); got != "Emaya · Plaça Major" || !gen {
		t.Errorf("underscore code title: %q %v", got, gen)
	}
	if got, gen := siteTitle("Parking Plaza Patines", "X", ""); got != "Parking Plaza Patines" || gen {
		t.Errorf("human title kept: %q %v", got, gen)
	}
}

func TestChunkOfMatchesSlippyTiles(t *testing.T) {
	// Alcalá de Guadaíra is in z8 tile 123/99 (same math as shared/overlays.ts).
	if got := ChunkOf(37.3376, -5.8571); got != "123/99" {
		t.Fatalf("ChunkOf = %s", got)
	}
}

func TestPublishWritesChunksManifestAndEmptiesVanishedChunks(t *testing.T) {
	ctx := context.Background()
	b := newMem()
	feats := parseSample(t)
	now := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	m, err := Publish(ctx, b, "src", feats, now)
	if err != nil {
		t.Fatal(err)
	}
	if m.Count != 3 || len(m.Chunks) != 3 || m.BuiltAt != "2026-12-07T10:00:00Z" {
		t.Fatalf("manifest %+v", m)
	}
	var chunk []Feature
	if err := json.Unmarshal(b.objs[ChunkKey("src", "123/99")], &chunk); err != nil || len(chunk) != 1 || chunk[0].ID != feats[0].ID {
		t.Fatalf("chunk: %v %+v", err, chunk)
	}
	// Second build without the Madrid site: its chunk is emptied, not left stale.
	if _, err := Publish(ctx, b, "src", feats[:1], now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	madrid := ChunkKey("src", ChunkOf(feats[1].Lat, feats[1].Lng))
	if string(b.objs[madrid]) != "[]" {
		t.Fatalf("vanished chunk not emptied: %s", b.objs[madrid])
	}
	got, _ := ReadManifest(ctx, b, "src")
	if got.Count != 1 || len(got.Chunks) != 1 {
		t.Fatalf("manifest after shrink %+v", got)
	}
}

type fakeIngester struct {
	feats []Feature
	err   error
	calls int
}

func (f *fakeIngester) Name() string          { return "fake" }
func (f *fakeIngester) MaxAge() time.Duration { return 20 * time.Hour }
func (f *fakeIngester) Fetch(context.Context) ([]Feature, error) {
	f.calls++
	return f.feats, f.err
}

func TestRefreshDueSkipsFreshAndKeepsSnapshotOnFailure(t *testing.T) {
	ctx := context.Background()
	b := newMem()
	now := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	in := &fakeIngester{feats: parseSample(t)}
	if err := RefreshDue(ctx, b, []Ingester{in}, clock); err != nil || in.calls != 1 {
		t.Fatalf("first run: %v calls=%d", err, in.calls)
	}
	now = now.Add(2 * time.Hour)
	if err := RefreshDue(ctx, b, []Ingester{in}, clock); err != nil || in.calls != 1 {
		t.Fatalf("fresh snapshot must not refetch: %v calls=%d", err, in.calls)
	}
	now = now.Add(20 * time.Hour)
	in.feats = nil
	if err := RefreshDue(ctx, b, []Ingester{in}, clock); err == nil || in.calls != 2 {
		t.Fatalf("empty fetch must error: %v calls=%d", err, in.calls)
	}
	if m, _ := ReadManifest(ctx, b, "fake"); m == nil || m.Count != 3 {
		t.Fatalf("previous snapshot must survive an empty fetch: %+v", m)
	}
	b.getErr = errors.New("r2 down")
	if err := RefreshDue(ctx, b, []Ingester{in}, clock); err == nil || in.calls != 2 {
		t.Fatalf("R2 read error must not rebuild blindly: %v calls=%d", err, in.calls)
	}
}

func TestFetchStreamsFeed(t *testing.T) {
	body, _ := os.ReadFile("testdata/electrolineras-sample.xml")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write(body) }))
	defer srv.Close()
	feats, err := ESOfficialChargers{URL: srv.URL}.Fetch(context.Background())
	if err != nil || len(feats) != 3 {
		t.Fatalf("fetch: %v %d", err, len(feats))
	}
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) }))
	defer bad.Close()
	if _, err := (ESOfficialChargers{URL: bad.URL}).Fetch(context.Background()); err == nil {
		t.Fatal("HTTP 503 must fail")
	}
}
