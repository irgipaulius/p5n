package landmask

import "testing"

func TestNearLand(t *testing.T) {
	if !NearLand(37.9922, -1.1307) {
		t.Fatal("Murcia should be land")
	}
	if !NearLand(-27.47, 153.03) {
		t.Fatal("Brisbane should be land")
	}
	if !NearLand(25, 10) {
		t.Fatal("Sahara should be land")
	}
	if NearLand(0, -150) {
		t.Fatal("mid-Pacific should be open water")
	}
	if NearLand(30, -40) {
		t.Fatal("mid-Atlantic should be open water")
	}
	if NearLand(35, 18) {
		t.Fatal("open Mediterranean should be water")
	}
}
