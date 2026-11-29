package spiral

import "math"

const (
	// EarthRadiusKm is the mean radius used for great-circle steps.
	EarthRadiusKm = 6371.0
	// RCapKm stops the spiral just short of the antipode (~20,015 km).
	RCapKm = 20000
	// CoveredPlaceMin is how many stored places inside the merge radius count
	// as "already scraped", so the walker skips the HTTP call and lengthens the step.
	CoveredPlaceMin = 20
	// OceanStepKm is the ground spacing while crossing open water. Small enough
	// not to step over an island, and there is no park4night request on those steps.
	OceanStepKm = 50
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

// StepKmFromResult matches the old Worker: step follows NEW pins, not the wire cap.
// Saturated (~cap new) slows down; zero new jumps to StepMax.
func StepKmFromResult(newCount, cap int, stepMin, stepMax float64) float64 {
	if cap <= 0 {
		cap = 100
	}
	if newCount >= cap {
		return Clamp(16, stepMin, math.Min(22, stepMax))
	}
	if newCount <= 0 {
		return stepMax
	}
	switch {
	case newCount < 5:
		return Clamp(95, stepMin, stepMax)
	case newCount < 15:
		return Clamp(70, stepMin, stepMax)
	case newCount < 40:
		return Clamp(48, stepMin, stepMax)
	case newCount < 70:
		return Clamp(34, stepMin, stepMax)
	case newCount < 90:
		return Clamp(24, stepMin, stepMax)
	default:
		return Clamp(16, stepMin, stepMax)
	}
}

func MergeStep(prev, observed float64, saturated bool, stepMin, stepMax float64) float64 {
	if saturated {
		return Clamp(math.Min(prev, observed), stepMin, stepMax)
	}
	return Clamp(prev*0.35+observed*0.65, stepMin, stepMax)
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

// Advance one Archimedean step on the globe.
// The ring spacing uses the small-circle radius, so the ground step stays
// about StepKm even as the spiral passes a pole.
func Advance(state State, origin Point, pol Policy) (Point, State, bool) {
	step := Clamp(state.StepKm, pol.StepMin, pol.StepMax)
	if step <= 0 {
		step = pol.StepMin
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
