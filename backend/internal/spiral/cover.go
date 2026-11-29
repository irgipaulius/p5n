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

// Coverage is how far this response actually proved, measured from the query.
//
// Park4night returns the nearest cap pins and nothing else. R is the distance
// to the farthest pin that still belongs to this cluster. The next query may
// move at most 2R: that is the touching distance of two disks of radius R.
// Moving farther leaves a gap the 100-pin cap will not fill in later.
//
// Pins already in the database are removed before R is measured. They were
// duplicate payload. If every returned pin was already stored, R is taken
// from that whole disk so the walk leaves it instead of downloading it again.
// A short page ignores a distant outlier separated from the local cluster by
// a large gap; one pin hundreds of kilometres away must not set the step.
func Coverage(query Point, hits []Hit, cap int) (radiusKm, stepKm float64) {
	if cap <= 0 {
		cap = 100
	}
	if len(hits) == 0 {
		return 0, EmptyStepKm
	}
	var all, fresh []float64
	for _, h := range hits {
		d := Haversine(query, Point{Lat: h.Lat, Lng: h.Lng})
		all = append(all, d)
		if h.Fresh {
			fresh = append(fresh, d)
		}
	}
	sort.Float64s(all)
	full := len(hits) >= cap
	if len(fresh) == 0 {
		radiusKm = clusterRadius(all, full)
	} else {
		sort.Float64s(fresh)
		// Mixed page: only the new pins. A full page of entirely new pins
		// proves the disk out to the farthest of them.
		radiusKm = clusterRadius(fresh, full && len(fresh) == len(hits))
	}
	stepKm = 2 * radiusKm
	if stepKm < MinStepKm {
		stepKm = MinStepKm
	}
	return radiusKm, stepKm
}

// clusterRadius is the farthest distance that is still part of the same
// cluster. full means the page was the k-NN cap, so the farthest pin is the
// proven disk even if the spacing widens.
func clusterRadius(sorted []float64, full bool) float64 {
	if len(sorted) == 0 {
		return 0
	}
	if full {
		return sorted[len(sorted)-1]
	}
	r := sorted[0]
	for i := 1; i < len(sorted); i++ {
		gap := sorted[i] - sorted[i-1]
		spacing := r
		if i >= 2 {
			spacing = (sorted[i-1] - sorted[0]) / float64(i-1)
		}
		limit := math.Max(20, spacing*4)
		if gap > limit {
			break
		}
		r = sorted[i]
	}
	return r
}

// NextState places the following query from the response just collected at
// the current cursor. The hop is Coverage's step, aimed along the spiral and
// pulled toward the new pins so the next request overlaps undiscovered
// ground instead of the side already in the database. The cursor radius is
// never rewound.
func NextState(state State, origin Point, hits []Hit, pol Policy) (State, bool) {
	query := Position(state, origin)
	radius, step := Coverage(query, hits, pol.Cap)
	state.StepKm = step
	point, next, ok := Advance(state, origin, pol)
	if !ok {
		return state, false
	}
	_ = point
	bearing, aimed := aim(query, state.Theta+math.Pi/2, hits, radius)
	if !aimed {
		return next, true
	}
	target := Destination(query, bearing, step)
	r, th := polar(origin, target)
	if r+0.05 < state.RKm {
		return next, true
	}
	landed := Destination(origin, th, r)
	if Haversine(query, landed) > step+1 {
		return next, true
	}
	next.RKm = r
	next.Theta = th
	next.StepKm = step
	return next, true
}

// aim blends the spiral tangent with the bearing of the new pins that sit
// inside the coverage radius. Stored pins are not part of that average.
func aim(query Point, tangent float64, hits []Hit, radius float64) (float64, bool) {
	var sx, sy float64
	n := 0
	for _, h := range hits {
		if !h.Fresh {
			continue
		}
		d := Haversine(query, Point{Lat: h.Lat, Lng: h.Lng})
		if radius > 0 && d > radius+0.5 {
			continue
		}
		b := Bearing(query, Point{Lat: h.Lat, Lng: h.Lng})
		w := math.Max(d, 0.5)
		sx += w * math.Cos(b)
		sy += w * math.Sin(b)
		n++
	}
	if n == 0 || math.Hypot(sx, sy) < 0.5 {
		return tangent, false
	}
	fresh := math.Atan2(sy, sx)
	if fresh < 0 {
		fresh += 2 * math.Pi
	}
	// Mostly the spiral, so the walk keeps circling out from the origin.
	// The fresh-pin pull is enough to stop the next query sitting on the
	// already-stored side of the disk.
	return blendBearing(tangent, fresh, 0.4), true
}

func blendBearing(a, b, w float64) float64 {
	x := (1-w)*math.Cos(a) + w*math.Cos(b)
	y := (1-w)*math.Sin(a) + w*math.Sin(b)
	th := math.Atan2(y, x)
	if th < 0 {
		th += 2 * math.Pi
	}
	return th
}

// ExitDistance is how far to walk on bearing to leave a proven disk.
// bearing 0 is north. The result is the forward intersection, so a heading
// through the middle crosses the disk once and does not stop inside it.
func ExitDistance(point, center Point, coverKm, bearing float64) float64 {
	if coverKm <= 0 {
		return MinStepKm
	}
	north := (center.Lat - point.Lat) * 111.32
	east := (center.Lng - point.Lng) * 111.32 * math.Cos(point.Lat*math.Pi/180)
	dirN := math.Cos(bearing)
	dirE := math.Sin(bearing)
	dot := east*dirE + north*dirN
	d2 := east*east + north*north
	disc := dot*dot - (d2 - coverKm*coverKm)
	if disc < 0 {
		return coverKm
	}
	t := dot + math.Sqrt(disc)
	if t < MinStepKm {
		t = MinStepKm
	}
	if t > 2*coverKm {
		t = 2 * coverKm
	}
	return t + 0.5
}

func polar(origin, target Point) (rKm, theta float64) {
	rKm = Haversine(origin, target)
	theta = Bearing(origin, target)
	return rKm, theta
}
