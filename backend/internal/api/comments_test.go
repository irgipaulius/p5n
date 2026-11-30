package api

import "testing"

func TestParseComments(t *testing.T) {
	body := []byte(`{"status":"OK","commentaires":[
		{"id":"1","note":"5","commentaire":"  clean site ","uuid":"Unkepla","date_creation":"2026-08-29 18:55:51"},
		{"id":"2","note":"","commentaire":"","uuid":"nobody","date_creation":"2026-01-01"}
	]}`)
	rows := parseComments(body)
	if len(rows) != 1 {
		t.Fatalf("got %d", len(rows))
	}
	if rows[0].ID != "1" || rows[0].Author != "Unkepla" || rows[0].Comment != "clean site" {
		t.Fatalf("%+v", rows[0])
	}
	if rows[0].Rating == nil || *rows[0].Rating != 5 {
		t.Fatalf("rating %+v", rows[0].Rating)
	}
}
