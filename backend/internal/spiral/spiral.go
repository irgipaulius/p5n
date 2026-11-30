package spiral

import "math"

const (
	// EarthRadiusKm is the mean radius used for great-circle steps.
	EarthRadiusKm = 6371.0
	// RCapKm stops the spiral just short of the antipode (~20,015 km).
	RCapKm = 20000
	// MinStepKm keeps a probe that landed on top of a pin from stalling.
	MinStepKm = 1
	// EmptyStepKm is the hop when the response has no pins ahead. Small enough
	// to keep sampling the coast instead of leaving Spain.
	EmptyStepKm = 8
	// OceanStepKm is the ground spacing while crossing open water. There is no
	// park4night request on those steps, and the hop stays short so an island
	// is not stepped over.
	OceanStepKm = 30
)

type State struct {
	RKm    float64
	Theta  float64
	StepKm float64
}

type Point struct {
	Lat float64
	Lng float64
}

type Policy struct {
	StepMin float64
	StepMax float64
	RMax    float64
	Cap     int
}

func Clamp(n, lo, hi float64) float64 {
	return math.Max(lo, math.Min(hi, n))
}

// RadiusLimit is the spiral cap, never past RCapKm.
func RadiusLimit(pol Policy) float64 {
	if pol.RMax <= 0 || pol.RMax > RCapKm {
		return RCapKm
	}
	return pol.RMax
}

// Destination is the point `distanceKm` from origin along `bearingRad`
// (0 = north, increasing toward east). Latitude stays inside [-90, 90].
func Destination(origin Point, bearingRad, distanceKm float64) Point {
	if distanceKm <= 0 {
		return Point{Lat: round5(origin.Lat), Lng: wrapLng(origin.Lng)}
	}
	delta := distanceKm / EarthRadiusKm
	lat1 := origin.Lat * math.Pi / 180
	lng1 := origin.Lng * math.Pi / 180
	sinLat2 := math.Sin(lat1)*math.Cos(delta) + math.Cos(lat1)*math.Sin(delta)*math.Cos(bearingRad)
	sinLat2 = Clamp(sinLat2, -1, 1)
	lat2 := math.Asin(sinLat2)
	y := math.Sin(bearingRad) * math.Sin(delta) * math.Cos(lat1)
	x := math.Cos(delta) - math.Sin(lat1)*sinLat2
	lng2 := lng1 + math.Atan2(y, x)
	return Point{Lat: round5(lat2 * 180 / math.Pi), Lng: round5(wrapLng(lng2 * 180 / math.Pi))}
}

// Position is the sample at the current cursor, without advancing it.
func Position(state State, origin Point) Point {
	if state.RKm <= 0 {
		return Destination(origin, 0, 0)
	}
	return Destination(origin, state.Theta, state.RKm)
}

// Advance one step on the globe. StepKm is the ground distance, already chosen
// from the last park4night response. It is not stretched up to a policy maximum:
// a 130 km floor is what made successive queries land in different countries.
func Advance(state State, origin Point, pol Policy) (Point, State, bool) {
	step := state.StepKm
	if step < MinStepKm {
		step = MinStepKm
	}
	if state.RKm <= 0 {
		return Destination(origin, 0, 0), State{RKm: step, Theta: 0, StepKm: step}, true
	}
	if state.RKm > RadiusLimit(pol) {
		return Point{}, state, false
	}
	point := Destination(origin, state.Theta, state.RKm)
	ring := EarthRadiusKm * math.Sin(state.RKm/EarthRadiusKm)
	if ring < step {
		ring = step
	}
	nextTheta := state.Theta + step/ring
	nextR := state.RKm
	if nextTheta >= math.Pi*2 {
		nextTheta -= math.Pi * 2
		nextR += step
	}
	return point, State{RKm: nextR, Theta: nextTheta, StepKm: step}, true
}

func round5(v float64) float64 {
	return math.Round(v*1e5) / 1e5
}

func wrapLng(lng float64) float64 {
	for lng > 180 {
		lng -= 360
	}
	for lng < -180 {
		lng += 360
	}
	return lng
}

// Haversine is the great-circle distance in kilometres.
func Haversine(a, b Point) float64 {
	lat1 := a.Lat * math.Pi / 180
	lat2 := b.Lat * math.Pi / 180
	dLat := lat2 - lat1
	dLng := (b.Lng - a.Lng) * math.Pi / 180
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(lat1)*math.Cos(lat2)*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * EarthRadiusKm * math.Asin(math.Min(1, math.Sqrt(h)))
}

// Bearing is the initial heading from a to b, radians, 0 = north, east positive.
func Bearing(a, b Point) float64 {
	lat1 := a.Lat * math.Pi / 180
	lat2 := b.Lat * math.Pi / 180
	dLng := (b.Lng - a.Lng) * math.Pi / 180
	y := math.Sin(dLng) * math.Cos(lat2)
	x := math.Cos(lat1)*math.Sin(lat2) - math.Sin(lat1)*math.Cos(lat2)*math.Cos(dLng)
	th := math.Atan2(y, x)
	if th < 0 {
		th += 2 * math.Pi
	}
	return th
}
