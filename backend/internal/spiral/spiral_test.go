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

func TestAllNewAdvancesLessThanKnown(t *testing.T) {
	query := Point{Lat: 37.99, Lng: -1.13}
	travel := 0.0 // north
	allNew := []Hit{
		hitAt(query, 0, 4, true),
		hitAt(query, 0.2, 8, true),
		hitAt(query, -0.2, 12, true),
	}
	mixed := []Hit{
		hitAt(query, 0, 4, false),
		hitAt(query, 0.2, 8, true),
		hitAt(query, -0.2, 12, true),
	}
	known := []Hit{
		hitAt(query, 0, 4, false),
		hitAt(query, 0.2, 8, false),
		hitAt(query, -0.2, 12, false),
	}
	a := StepAlong(query, travel, allNew)
	b := StepAlong(query, travel, mixed)
	c := StepAlong(query, travel, known)
	if !(a < b && b < c) {
		t.Fatalf("steps new=%.1f mixed=%.1f known=%.1f", a, b, c)
	}
	if a > 10 {
		t.Fatalf("all-new step %.1f is too long for a 12 km cluster", a)
	}
	if c > MaxStepKm {
		t.Fatalf("known step %.1f exceeds cap", c)
	}
}

func TestOutlierAheadDoesNotLeaveSpain(t *testing.T) {
	query := Point{Lat: 37.99, Lng: -1.13}
	hits := []Hit{
		hitAt(query, 0, 4, true),
		hitAt(query, 0.1, 8, true),
		hitAt(query, 0.2, 12, true),
		hitAt(query, 0, 220, true),
	}
	step := StepAlong(query, 0, hits)
	if step > 12 {
		t.Fatalf("step %.1f followed the 220 km pin", step)
	}
}

func TestWalkStaysAShortHopFromTheQuery(t *testing.T) {
	origin := Point{Lat: 37.9922, Lng: -1.1307}
	state := State{RKm: 180, Theta: 0.4, StepKm: 130}
	query := Position(state, origin)
	travel := TravelBearing(state.Theta)
	hits := []Hit{
		hitAt(query, travel, 6, true),
		hitAt(query, travel+0.2, 10, true),
		hitAt(query, travel+math.Pi, 40, true), // behind the walk, ignored
	}
	next, ok := Walk(state, origin, hits, Policy{RMax: 20000})
	if !ok {
		t.Fatal("expected a next point")
	}
	got := Haversine(query, Position(next, origin))
	if got > MaxStepKm+1 {
		t.Fatalf("moved %.1f km", got)
	}
	if next.RKm+0.05 < state.RKm {
		t.Fatalf("rewound %+v", next)
	}
	if math.Abs(got-next.StepKm) > 1.5 {
		t.Fatalf("ground %.1f vs step %.1f", got, next.StepKm)
	}
}

func TestEmptyResponseDoesNotJump(t *testing.T) {
	step := StepAlong(Point{Lat: 38, Lng: -1}, 0, nil)
	if step != EmptyStepKm {
		t.Fatalf("step %v", step)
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
