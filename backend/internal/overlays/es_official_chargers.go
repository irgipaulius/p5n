package overlays

import (
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

// ESOfficialChargers ingests Spain's official public charging point register
// (MITECO data published by the DGT National Access Point as DATEX II, CC BY).
// Sites with a Type 2, CCS2, CHAdeMO or Schuko connector are kept.
type ESOfficialChargers struct {
	// URL overrides the feed address in tests.
	URL    string
	Client *http.Client
}

const esOfficialFeed = "https://nap.dgt.es/datex2/v3/miterd/EnergyInfrastructureTablePublication/electrolineras.xml"

func (ESOfficialChargers) Name() string          { return "es-official-chargers" }
func (ESOfficialChargers) MaxAge() time.Duration { return 20 * time.Hour }

func (e ESOfficialChargers) Fetch(ctx context.Context) ([]Feature, error) {
	url := e.URL
	if url == "" {
		url = esOfficialFeed
	}
	client := e.Client
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Minute}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("feed: HTTP %d", resp.StatusCode)
	}
	return ParseESOfficialChargers(resp.Body)
}

type dxValues struct {
	Values []string `xml:"values>value"`
}

func (v dxValues) first() string {
	for _, s := range v.Values {
		if s = strings.TrimSpace(s); s != "" {
			return s
		}
	}
	return ""
}

type dxSite struct {
	ID          string     `xml:"id,attr"`
	Name        dxValues   `xml:"name"`
	LastUpdated string     `xml:"lastUpdated"`
	Hours       []string   `xml:"operatingHours>label"`
	Address     []dxValues `xml:"locationReference>_locationReferenceExtension>facilityLocation>address>addressLine>text"`
	Lat         float64    `xml:"locationReference>coordinatesForDisplay>latitude"`
	Lng         float64    `xml:"locationReference>coordinatesForDisplay>longitude"`
	Operator    struct {
		ID   string   `xml:"id,attr"`
		Name dxValues `xml:"name"`
	} `xml:"operator"`
	Stations []struct {
		Auth   []string `xml:"authenticationAndIdentificationMethods"`
		Points []struct {
			Connectors []struct {
				Type   string  `xml:"connectorType"`
				Format string  `xml:"connectorFormat"`
				Power  float64 `xml:"maxPowerAtSocket"`
			} `xml:"connector"`
		} `xml:"refillPoint"`
	} `xml:"energyInfrastructureStation"`
}

// ParseESOfficialChargers stream-parses the DATEX II table (about 80 MB) site by site.
func ParseESOfficialChargers(r io.Reader) ([]Feature, error) {
	dec := xml.NewDecoder(r)
	var out []Feature
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		start, ok := tok.(xml.StartElement)
		if !ok || start.Name.Local != "energyInfrastructureSite" {
			continue
		}
		var s dxSite
		if err := dec.DecodeElement(&s, &start); err != nil {
			return nil, err
		}
		if f, ok := s.feature(); ok {
			out = append(out, f)
		}
	}
	return out, nil
}

var officialPlugTypes = map[string]string{
	"iec62196T2":      "type2",
	"iec62196T2COMBO": "ccs2",
	"chademo":         "chademo",
	"domesticF":       "schuko",
	"domesticE":       "schuko",
}

// officialPlugID maps DATEX II connectorType + connectorFormat onto the shared plug ids.
func officialPlugID(typ, format string) (string, bool) {
	kind, ok := officialPlugTypes[typ]
	if !ok {
		return "", false
	}
	if kind == "type2" {
		if format == "cableMode3" {
			return "type2-tethered", true
		}
		return "type2-socket", true
	}
	return kind, true
}

func plugList(n map[string]int, w map[string]float64) []map[string]any {
	order := []string{"type2-socket", "type2-tethered", "ccs2", "chademo", "schuko"}
	out := make([]map[string]any, 0, len(n))
	for _, id := range order {
		c, ok := n[id]
		if !ok {
			continue
		}
		item := map[string]any{"id": id, "n": c}
		if watts := w[id]; watts > 0 {
			item["kw"] = math.Round(watts/100) / 10
		}
		out = append(out, item)
	}
	return out
}

var payNames = map[string]string{
	"apps": "App", "rfid": "RFID card", "creditCard": "Bank card", "debitCard": "Bank card", "nfc": "Contactless", "pinpad": "PIN pad",
}

func (s dxSite) feature() (Feature, bool) {
	if s.ID == "" || (s.Lat == 0 && s.Lng == 0) || math.Abs(s.Lat) > 90 || math.Abs(s.Lng) > 180 {
		return Feature{}, false
	}
	type2, type2W, anyW := 0, 0.0, 0.0
	plugN := map[string]int{}
	plugW := map[string]float64{}
	pay := map[string]bool{}
	for _, st := range s.Stations {
		for _, a := range st.Auth {
			if p, ok := payNames[strings.TrimSpace(a)]; ok {
				pay[p] = true
			}
		}
		for _, pt := range st.Points {
			for _, c := range pt.Connectors {
				id, ok := officialPlugID(strings.TrimSpace(c.Type), strings.TrimSpace(c.Format))
				if !ok {
					continue
				}
				plugN[id]++
				if c.Power > plugW[id] {
					plugW[id] = c.Power
				}
				if c.Power > anyW {
					anyW = c.Power
				}
				if id == "type2-socket" || id == "type2-tethered" {
					type2++
					if c.Power > type2W {
						type2W = c.Power
					}
				}
			}
		}
	}
	if len(plugN) == 0 {
		return Feature{}, false
	}
	operator := cleanOperator(s.Operator.Name.first())
	address := siteAddress(s.Address)
	kwW := type2W
	if kwW == 0 {
		kwW = anyW
	}
	props := map[string]any{
		"connectors": type2,
		"access":     "Public",
		"plugs":      plugList(plugN, plugW),
	}
	if kwW > 0 {
		props["kw"] = math.Round(kwW/100) / 10
	}
	if operator != "" {
		props["operator"] = operator
	}
	if address != "" {
		props["address"] = address
	}
	if len(pay) > 0 {
		props["pay"] = sortedKeys(pay)
	}
	if len(s.Hours) > 0 {
		if h := FormatHours(s.Hours[0]); h != "" {
			props["hours"] = h
		}
	}
	title, generated := siteTitle(s.Name.first(), operator, address)
	if generated {
		// Lets the map prefer another source's human name for the same place.
		props["title_generated"] = true
	}
	return Feature{
		ID:      "es-official-chargers:" + s.ID,
		Source:  "es-official-chargers",
		Lat:     math.Round(s.Lat*1e6) / 1e6,
		Lng:     math.Round(s.Lng*1e6) / 1e6,
		Title:   title,
		Updated: dateOnly(s.LastUpdated),
		Country: "ES",
		Props:   props,
	}, true
}

func sortedKeys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func dateOnly(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 10 {
		return s[:10]
	}
	return s
}

// siteAddress joins "Dirección" and "Municipio" lines without their labels.
func siteAddress(lines []dxValues) string {
	var street, town string
	for _, l := range lines {
		v := l.first()
		label, value, ok := strings.Cut(v, ":")
		if !ok {
			continue
		}
		value = strings.TrimSpace(value)
		switch strings.TrimSpace(label) {
		case "Dirección":
			street = tidyStreet(value)
		case "Municipio":
			town = value
		}
	}
	switch {
	case street != "" && town != "" && !strings.Contains(strings.ToLower(street), strings.ToLower(town)):
		return street + ", " + town
	case street != "":
		return street
	default:
		return town
	}
}

var commaNoSpace = regexp.MustCompile(`,(\S)`)

func tidyStreet(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	return commaNoSpace.ReplaceAllString(s, ", $1")
}

var (
	legalSuffix   = regexp.MustCompile(`(?i)[\s,]+(S\.?\s?A\.?\s?U\.?|S\.?\s?L\.?\s?U\.?|S\.?\s?A\.?|S\.?\s?L\.?|S\.?\s?C\.?\s?A\.?|S\.?\s?COOP\.?)$`)
	parenBrand    = regexp.MustCompile(`^\(([^)]+)\)`)
	codeLikeName  = regexp.MustCompile(`_|^[^\s]*\d[^\s]*$`)
	corporateTail = regexp.MustCompile(`(?i)\s+(clientes|soluciones energ[eé]ticas)$`)
)

// cleanOperator drops legal suffixes and shouting: "IBERDROLA CLIENTES S.A.U" -> "Iberdrola Clientes".
// A leading "(BRAND)" wins: "(ZUNDER) Grupo Easycharger SA" -> "Zunder".
func cleanOperator(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if m := parenBrand.FindStringSubmatch(s); m != nil {
		s = m[1]
	}
	for {
		t := legalSuffix.ReplaceAllString(s, "")
		if t == s {
			break
		}
		s = t
	}
	s = strings.TrimRight(s, " ,.")
	s = corporateTail.ReplaceAllString(s, "")
	if s == strings.ToUpper(s) {
		s = titleCase(s)
	}
	return s
}

func titleCase(s string) string {
	words := strings.Fields(strings.ToLower(s))
	for i, w := range words {
		if len([]rune(w)) <= 2 && i > 0 {
			continue // de, la, y
		}
		r := []rune(w)
		r[0] = unicode.ToUpper(r[0])
		words[i] = string(r)
	}
	return strings.Join(words, " ")
}

// siteTitle keeps a human name; register codes ("E-SE-Alcala-001") become "Operator · street"
// and generated is true.
func siteTitle(name, operator, address string) (title string, generated bool) {
	if name != "" && !codeLikeName.MatchString(name) && !strings.EqualFold(name, operator) {
		return name, false
	}
	street := address
	if i := strings.Index(address, ","); i > 0 && operator != "" {
		street = address[:i]
	}
	switch {
	case operator != "" && street != "":
		return operator + " · " + street, true
	case operator != "":
		return operator, true
	case street != "":
		return street, true
	case name != "":
		return name, true
	}
	return "EV charger", true
}

var (
	dayIndex = map[string]int{"lunes": 0, "martes": 1, "miercoles": 2, "miércoles": 2, "jueves": 3, "viernes": 4, "sabado": 5, "sábado": 5, "domingo": 6}
	dayShort = []string{"Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"}
	dayRange = regexp.MustCompile(`([A-Za-zÁÉÍÓÚáéíóú]+)\s*\((\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})\)`)
)

// FormatHours turns "Martes (09:00 - 21:30) Lunes (09:00 - 21:30) ..." into
// "Mon–Fri 09:00–21:30 · closed Sat–Sun". Days that are not listed are closed.
func FormatHours(label string) string {
	var days [7]string
	seen := false
	for _, m := range dayRange.FindAllStringSubmatch(label, -1) {
		i, ok := dayIndex[strings.ToLower(m[1])]
		if !ok || days[i] != "" {
			continue
		}
		if m[3] == "00:00" || m[3] == "24:00" {
			m[3] = "23:59"
		}
		days[i] = m[2] + "–" + m[3]
		seen = true
	}
	if !seen {
		return ""
	}
	allDay := true
	for _, d := range days {
		if d != "00:00–23:59" {
			allDay = false
		}
	}
	if allDay {
		return "24/7"
	}
	var open, closed []string
	for i := 0; i < 7; {
		j := i
		for j+1 < 7 && days[j+1] == days[i] {
			j++
		}
		span := dayShort[i]
		if j > i {
			span += "–" + dayShort[j]
		}
		if days[i] == "" {
			closed = append(closed, span)
		} else {
			hours := days[i]
			if hours == "00:00–23:59" {
				hours = "24h"
			}
			open = append(open, span+" "+hours)
		}
		i = j + 1
	}
	out := strings.Join(open, ", ")
	if len(closed) > 0 {
		out += " · closed " + strings.Join(closed, ", ")
	}
	return out
}
