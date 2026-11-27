package api

import "testing"

func TestPinTypeMatchesMapCodes(t *testing.T) {
	cases := map[string]int{"PN": 4, "ACC_G": 14, "7": 7, "": 3, "??": 3, "99": 3}
	for code, want := range cases {
		if got := pinType(code); got != want {
			t.Errorf("pinType(%q) = %d, want %d", code, got, want)
		}
	}
}
