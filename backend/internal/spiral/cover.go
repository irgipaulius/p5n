package spiral

import (
	"math"
	"sort"
)

// Hit is one pin from lieuxGetFilter. Fresh is false when that place was
// already stored before this response.
type Hit struct {
	Lat   float64
	Lng   float64
	Fresh bool
}

const (
	// FreshFrac stops short of the furthest pin when every pin is new.
	// The next circle still covers the pins the 100-cap left just outside.
	FreshFrac = 0.6
	// MixedFrac is a little further: some of the page was already stored,
	// so the previous circle overlapped known ground.
	MixedFrac = 0.95
	// KnownFrac steps just past a page that was entirely already stored.
	KnownFrac = 1.2
	// MaxStepKm is a short hop inside one region. A larger step skips towns in Spain.
	MaxStepKm = 22
	// KnownSkipKm is how far to walk, without a request, through a neighborhood
	// that already has stored pins.
	KnownSkipKm = 7
	// KnownSkipRadiusKm is the box that counts as "already stored here".
	KnownSkipRadiusKm = 5
	// KnownSkipMinPins is how many stored pins in that box mean the spot is filled.
	KnownSkipMinPins = 20
)

// TravelBearing is the direction of the next ground step along the spiral:
// around the ring, not a fixed angle that grows with radius.
func TravelBearing(theta float64) float64 {
	b := theta + math.Pi/2
	if b >= 2*math.Pi {
		b -= 2 * math.Pi
	}
	if b < 0 {
		b += 2 * math.Pi
	}
	return b
}

// StepAlong is the ground distance to the next query.
//
// The reach is the furthest returned pin that still sits ahead of the query,
// in the direction the spiral is walking, and that belongs to the same local
// cluster. The next hop is a fraction of that distance: less when every pin
// is new, a bit more when some were already in the database. It is never an
// angle, and it never exceeds MaxStepKm.
func StepAlong(query Point, travel float64, hits []Hit) float64 {
	if len(hits) == 0 {
		return EmptyStepKm
	}
	fresh := 0
	var ahead []float64
	for _, h := range hits {
		p := Point{Lat: h.Lat, Lng: h.Lng}
		d := Haversine(query, p)
		if h.Fresh {
			fresh++
		}
		if d < 0.2 {
			continue
		}
		if angleBetween(travel, Bearing(query, p)) <= math.Pi/2 {
			ahead = append(ahead, d)
		}
	}
	reach := forwardReach(ahead)
	if reach < 2 {
		reach = EmptyStepKm
	}
	frac := MixedFrac
	switch {
	case fresh == len(hits):
		frac = FreshFrac
	case fresh == 0:
		frac = KnownFrac
	}
	step := reach * frac
	if step < MinStepKm {
		step = MinStepKm
	}
	if step > MaxStepKm {
		step = MaxStepKm
	}
	return step
}

// Walk moves the cursor StepAlong kilometres along the spiral. The next point
// is that ground distance from the query. The radius is not replaced by a
// new bearing, which is what was throwing the walker to another country.
func Walk(state State, origin Point, hits []Hit, pol Policy) (State, bool) {
	query := Position(state, origin)
	state.StepKm = StepAlong(query, TravelBearing(state.Theta), hits)
	_, next, ok := Advance(state, origin, pol)
	return next, ok
}

// forwardReach is the far edge of the local cluster. A pin sitting beyond a
// large gap is another region and must not set the step.
func forwardReach(dists []float64) float64 {
	if len(dists) == 0 {
		return 0
	}
	sort.Float64s(dists)
	r := dists[0]
	for i := 1; i < len(dists); i++ {
		gap := dists[i] - dists[i-1]
		spacing := r
		if i >= 2 {
			spacing = (dists[i-1] - dists[0]) / float64(i-1)
		}
		if gap > math.Max(12, spacing*3) {
			break
		}
		r = dists[i]
	}
	return r
}

func angleBetween(a, b float64) float64 {
	d := math.Mod(math.Abs(a-b), 2*math.Pi)
	if d > math.Pi {
		d = 2*math.Pi - d
	}
	return d
}
