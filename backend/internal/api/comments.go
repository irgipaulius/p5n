package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/irgipaulius/p5n/backend/internal/store"
)

const commentsURL = "https://guest.park4night.com/services/V4.1/commGet.php"

var commentsClient = &http.Client{Timeout: 12 * time.Second}

// loadComments fetches park4night comments when the place says it has some
// and none are stored yet. A fetch error leaves the place response intact.
func (a *API) loadComments(ctx context.Context, p *store.FullPlace) {
	if p.Reviews <= 0 || len(p.Comments) > 0 {
		return
	}
	rows, err := fetchComments(ctx, p.ID)
	if err != nil {
		return
	}
	if err := a.Store.SaveReviews(ctx, p.ID, rows); err != nil {
		return
	}
	p.Comments = rows
	p.Reviews = len(rows)
}

func fetchComments(ctx context.Context, placeID string) ([]store.Review, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, commentsURL+"?lieu_id="+placeID, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "p5n-cogs/0.1")
	resp, err := commentsClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("park4night %s", resp.Status)
	}
	return parseComments(body), nil
}

func parseComments(body []byte) []store.Review {
	var parsed struct {
		Commentaires []map[string]any `json:"commentaires"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil
	}
	out := make([]store.Review, 0, len(parsed.Commentaires))
	for _, row := range parsed.Commentaires {
		text := strings.TrimSpace(fmt.Sprint(row["commentaire"]))
		if text == "" || text == "<nil>" {
			continue
		}
		id := strings.TrimSpace(fmt.Sprint(row["id"]))
		if id == "" || id == "<nil>" {
			continue
		}
		rv := store.Review{
			ID:        id,
			Author:    strings.TrimSpace(fmt.Sprint(row["uuid"])),
			CreatedAt: strings.TrimSpace(fmt.Sprint(row["date_creation"])),
			Comment:   text,
		}
		if rv.Author == "<nil>" {
			rv.Author = ""
		}
		if rv.CreatedAt == "<nil>" {
			rv.CreatedAt = ""
		}
		if n := commentNote(row["note"]); n > 0 {
			rv.Rating = &n
		}
		out = append(out, rv)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt > out[j].CreatedAt })
	if len(out) > 40 {
		out = out[:40]
	}
	return out
}

func commentNote(v any) float64 {
	switch t := v.(type) {
	case float64:
		return t
	case string:
		f, _ := strconv.ParseFloat(strings.TrimSpace(t), 64)
		return f
	default:
		return 0
	}
}
