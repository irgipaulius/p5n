package spiral

import (
	"math"
	"testing"
)

func TestAdvanceDoesNotResetRadius(t *testing.T) {
	pol := Policy{StepMin: 10, StepMax: 130, RMax: 20000, Cap: 100}
	origin := Point{Lat: 37.9922, Lng: -1.1307}
	_, next, ok := Advance(State{RKm: 400, Theta: 1.2, StepKm: 28}, origin, pol)
	if !ok {
		t.Fatal("expected a point")
	}
	if next.RKm < 400 {
		t.Fatalf("cursor rewound: %+v", next)
	}
}

func TestStepIsTwoROfNewPins(t *testing.T) {
	query := Point{Lat: 32.0, Lng: 53.0}
	// Already-stored pins out at 40 km must not set the step.
	// New pins only reach 8 km, so the next query is 16 km away, not 130.
	hits := []Hit{
		{Lat: Destination(query, 0, 40).Lat, Lng: Destination(query, 0, 40).Lng, Fresh: false},
		{Lat: Destination(query, 1, 8).Lat, Lng: Destination(query, 1, 8).Lng, Fresh: true},
		{Lat: Destination(query, 2, 5).Lat, Lng: Destination(query, 2, 5).Lng, Fresh: true},
	}
	radius, step := Coverage(query, hits, 100)
	if math.Abs(radius-8) > 0.2 {
		t.Fatalf("radius %v", radius)
	}
	if math.Abs(step-16) > 0.2 {
		t.Fatalf("step %v", step)
	}
}

func TestDuplicateDiskUsesFullRadius(t *testing.T) {
	query := Point{Lat: 24.0, Lng: 45.0}
	far := Destination(query, 0.4, 11)
	hits := []Hit{{Lat: far.Lat, Lng: far.Lng, Fresh: false}}
	_, step := Coverage(query, hits, 100)
	if math.Abs(step-22) > 0.3 {
		t.Fatalf("step %v, want 22", step)
	}
}

func TestOutlierDoesNotSetStep(t *testing.T) {
	query := Point{Lat: 15.5, Lng: 44.2}
	hits := []Hit{
		hitAt(query, 0.2, 2, true),
		hitAt(query, 1.0, 4, true),
		hitAt(query, 2.0, 6, true),
		hitAt(query, 3.0, 250, true),
	}
	radius, step := Coverage(query, hits, 100)
	if radius > 20 {
		t.Fatalf("outlier inflated radius to %v", radius)
	}
	if step > 40 {
		t.Fatalf("step %v jumps countries", step)
	}
}

func TestFullPageKeepsFarthest(t *testing.T) {
	query := Point{Lat: 36, Lng: 3}
	hits := make([]Hit, 100)
	for i := range hits {
		hits[i] = hitAt(query, float64(i)*0.05, float64(i+1)*1.5, true)
	}
	radius, step := Coverage(query, hits, 100)
	want := 100 * 1.5
	if math.Abs(radius-want) > 1 {
		t.Fatalf("radius %v want %v", radius, want)
	}
	if math.Abs(step-2*want) > 2 {
		t.Fatalf("step %v", step)
	}
}

func TestEmptyResponseDoesNotJump(t *testing.T) {
	_, step := Coverage(Point{Lat: 1, Lng: 1}, nil, 100)
	if step != EmptyStepKm {
		t.Fatalf("step %v", step)
	}
}

func TestNextStateDoesNotKeepOldPitch(t *testing.T) {
	origin := Point{Lat: 37.9922, Lng: -1.1307}
	state := State{RKm: 4300, Theta: 0.8, StepKm: 130}
	query := Position(state, origin)
	hits := []Hit{hitAt(query, 0.3, 8, true)}
	next, ok := NextState(state, origin, hits, Policy{RMax: 20000, Cap: 100})
	if !ok {
		t.Fatal("expected a next point")
	}
	got := Haversine(query, Position(next, origin))
	if got < 12 || got > 18 {
		t.Fatalf("moved %.1f km after an 8 km pin; want about 16, old pitch was 130", got)
	}
	if next.RKm+0.05 < state.RKm {
		t.Fatalf("rewound %+v", next)
	}
}

func TestGroundStepDoesNotGrowWithRadius(t *testing.T) {
	origin := Point{Lat: 37.9922, Lng: -1.1307}
	pol := Policy{RMax: 20000}
	for _, r := range []float64{200, 4000, 8000} {
		st := State{RKm: r, Theta: 1.2, StepKm: 16}
		_, next, ok := Advance(st, origin, pol)
		if !ok {
			t.Fatalf("r=%v", r)
		}
		got := Haversine(Position(st, origin), Position(next, origin))
		if math.Abs(got-16) > 1.5 {
			t.Fatalf("r=%v ground step %.1f", r, got)
		}
	}
}

func TestExitDistanceLeavesTheDisk(t *testing.T) {
	point := Point{Lat: 30, Lng: 40}
	center := Destination(point, math.Pi, 5) // 5 km south
	away := ExitDistance(point, center, 20, 0)
	if away < 14 || away > 17 {
		t.Fatalf("heading away: %.1f", away)
	}
	through := ExitDistance(point, center, 20, math.Pi)
	if through < 24 || through > 27 {
		t.Fatalf("through the disk: %.1f", through)
	}
}

func hitAt(query Point, bearing, dist float64, fresh bool) Hit {
	p := Destination(query, bearing, dist)
	return Hit{Lat: p.Lat, Lng: p.Lng, Fresh: fresh}
}

func TestDestinationStaysOnGlobe(t *testing.T) {
	origin := Point{Lat: 51, Lng: 10}
	for _, r := range []float64{100, 5000, 10000, 15000, 18900, 20000} {
		for _, bearing := range []float64{0, 0.7, 2.1, 4.5} {
			p := Destination(origin, bearing, r)
			if p.Lat < -90 || p.Lat > 90 || p.Lng < -180 || p.Lng > 180 {
				t.Fatalf("off globe r=%v bearing=%v point=%+v", r, bearing, p)
			}
			d := Haversine(origin, p)
			if math.Abs(d-r) > 2 {
				t.Fatalf("distance r=%v got %v at %+v", r, d, p)
			}
		}
	}
}

func TestNorthOneDegree(t *testing.T) {
	p := Destination(Point{Lat: 0, Lng: 0}, 0, EarthRadiusKm*math.Pi/180)
	if math.Abs(p.Lat-1) > 0.02 || math.Abs(p.Lng) > 0.02 {
		t.Fatalf("got %+v", p)
	}
}

func TestStopsAtAntipode(t *testing.T) {
	pol := Policy{StepMin: 10, StepMax: 130, RMax: 22000, Cap: 100}
	_, _, ok := Advance(State{RKm: 20001, Theta: 0, StepKm: 28}, Point{Lat: 37.99, Lng: -1.13}, pol)
	if ok {
		t.Fatal("past 20000 km should end the lap")
	}
}
