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

func TestZeroNewJumpsStep(t *testing.T) {
	got := StepKmFromResult(0, 100, 10, 130)
	if got != 130 {
		t.Fatalf("got %v", got)
	}
}

func TestSaturatedSlows(t *testing.T) {
	got := StepKmFromResult(100, 100, 10, 130)
	if got > 22 {
		t.Fatalf("saturated step %v", got)
	}
}

func TestDestinationStaysOnGlobe(t *testing.T) {
	origin := Point{Lat: 51, Lng: 10}
	for _, r := range []float64{100, 5000, 10000, 15000, 18900, 20000} {
		for _, bearing := range []float64{0, 0.7, 2.1, 4.5} {
			p := Destination(origin, bearing, r)
			if p.Lat < -90 || p.Lat > 90 || p.Lng < -180 || p.Lng > 180 {
				t.Fatalf("off globe r=%v bearing=%v point=%+v", r, bearing, p)
			}
			d := haversine(origin, p)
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

func haversine(a, b Point) float64 {
	lat1 := a.Lat * math.Pi / 180
	lat2 := b.Lat * math.Pi / 180
	dLat := lat2 - lat1
	dLng := (b.Lng - a.Lng) * math.Pi / 180
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(lat1)*math.Cos(lat2)*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * EarthRadiusKm * math.Asin(math.Min(1, math.Sqrt(h)))
}
