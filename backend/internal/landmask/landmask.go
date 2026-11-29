// Package landmask is a 0.5° land-and-coast grid built from Natural Earth 110m.
// A cell is set when it contains land or touches a land cell, so open ocean and
// open sea are clear and a sample just offshore still counts as coast.
package landmask

import (
	_ "embed"
	"math"
)

const (
	cols = 720
	rows = 360
	step = 0.5
)

//go:embed mask.bin
var bits []byte

// NearLand reports whether lat/lng is on land or within one grid cell of it.
func NearLand(lat, lng float64) bool {
	if len(bits) == 0 || math.IsNaN(lat) || math.IsNaN(lng) {
		return true
	}
	col := int((lng + 180) / step)
	row := int((lat + 90) / step)
	if col < 0 {
		col = 0
	}
	if row < 0 {
		row = 0
	}
	if col >= cols {
		col = cols - 1
	}
	if row >= rows {
		row = rows - 1
	}
	i := row*cols + col
	return bits[i/8]&(1<<uint(i%8)) != 0
}
