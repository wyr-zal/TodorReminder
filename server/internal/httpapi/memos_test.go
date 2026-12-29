package httpapi

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"focus-memo/server/internal/attachments"
	"focus-memo/server/internal/config"
	"focus-memo/server/internal/store"
)

const testID = "11111111-1111-4111-8111-111111111111"
const testOp = "22222222-2222-4222-8222-222222222222"

func (f *fakeRepo) CreateMemo(_ context.Context, op string, input store.CreateMemoRequest) (store.Receipt, error) {
	f.input = input
	f.operation = op
	return store.Receipt{ID: testID, AppliedVersion: "1"}, f.writeErr
}
func (f *fakeRepo) GetMemo(_ context.Context, id string) (store.Memo, error) {
	if id != testID {
		return store.Memo{}, store.ErrNotFound
	}
	return f.memo, nil
}
func harness(t *testing.T) (*Server, *fakeRepo) {
	t.Helper()
	files, err := attachments.New(t.TempDir(), 1<<20, 100)
	if err != nil {
		t.Fatal(err)
	}
	repo := &fakeRepo{memo: store.Memo{ID: testID, Content: "hello", Version: "1"}}
	s, err := New(config.Config{MaxUploadBytes: 1 << 20, MaxImagePixels: 100}, repo, files)
	if err != nil {
		t.Fatal(err)
	}
	return s, repo
}
func request(s *Server, method, path, body, op string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	if op != "" {
		r.Header.Set("Idempotency-Key", op)
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}

func TestMemoHTTP(t *testing.T) {
	s, repo := harness(t)
	w := request(s, "POST", "/api/v1/memos", `{"content":"hello"}`, testOp)
	if w.Code != 201 {
		t.Fatalf("create: %d %s", w.Code, w.Body.String())
	}
	var receipt store.Receipt
	if err := json.Unmarshal(w.Body.Bytes(), &receipt); err != nil {
		t.Fatal(err)
	}
	if receipt.ID != testID || repo.operation != testOp || repo.input.Priority != "unimportant" || repo.input.Status != "not_started" || len(repo.input.Tags) != 1 || repo.input.Tags[0] != "TODO" {
		t.Fatalf("bad create normalization: %+v", repo.input)
	}
	w = request(s, "GET", "/api/v1/memos/"+testID, "", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), "hello") {
		t.Fatalf("get: %d %s", w.Code, w.Body.String())
	}
	for _, body := range []string{`{"content":"hello","unknown":1}`, `{"content":"hello","status":"pending"}`, `{"content":"hello"} {}`, `{"content":""}`, `{"content":"hello","type":"image"}`, `{"content":"hello","attachmentIds":["../../etc/passwd"]}`} {
		w = request(s, "POST", "/api/v1/memos", body, testOp)
		if w.Code != 422 {
			t.Fatalf("bad input accepted: %d %s", w.Code, body)
		}
	}
	w = request(s, "POST", "/api/v1/memos", `{"content":"hello"}`, "")
	if w.Code != 422 {
		t.Fatal("missing idempotency accepted")
	}
	w = request(s, "POST", "/api/v1/memos", `{"content":"`+strings.Repeat("a", 1<<20)+`"}`, testOp)
	if w.Code != 413 {
		t.Fatalf("body limit: %d", w.Code)
	}
	repo.writeErr = store.ErrIdempotencyMismatch
	w = request(s, "POST", "/api/v1/memos", `{"content":"hello"}`, testOp)
	if w.Code != 409 {
		t.Fatalf("mismatch: %d", w.Code)
	}
}

func TestCreateMemoNormalizesTags(t *testing.T) {
	for _, test := range []struct {
		name string
		body string
		want []string
	}{
		{name: "empty tags", body: `{"content":"hello","tags":[]}`, want: []string{"TODO"}},
		{name: "custom tags", body: `{"content":"hello","tags":["BUG"]}`, want: []string{"BUG"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			s, repo := harness(t)
			w := request(s, "POST", "/api/v1/memos", test.body, testOp)
			if w.Code != 201 {
				t.Fatalf("create: %d %s", w.Code, w.Body.String())
			}
			if len(repo.input.Tags) != len(test.want) {
				t.Fatalf("tags = %#v, want %#v", repo.input.Tags, test.want)
			}
			for i, tag := range test.want {
				if repo.input.Tags[i] != tag {
					t.Fatalf("tags = %#v, want %#v", repo.input.Tags, test.want)
				}
			}
		})
	}
}

func TestCreateMemoRejectsTextTypeWithAttachments(t *testing.T) {
	s, _ := harness(t)
	w := request(s, "POST", "/api/v1/memos", `{"content":"hello","type":"text","attachmentIds":["33333333-3333-4333-8333-333333333333"]}`, testOp)
	if w.Code != 422 {
		t.Fatalf("inconsistent memo type accepted: %d %s", w.Code, w.Body.String())
	}
}

func TestCreateMemoInfersImageTypeFromAttachments(t *testing.T) {
	s, repo := harness(t)
	w := request(s, "POST", "/api/v1/memos", `{"content":"hello","attachmentIds":["33333333-3333-4333-8333-333333333333"]}`, testOp)
	if w.Code != 201 || repo.input.Type != "image" {
		t.Fatalf("attachment type was not inferred: code=%d type=%q body=%s", w.Code, repo.input.Type, w.Body.String())
	}
}

func TestMemoMarkerFieldsValidateAndPassThrough(t *testing.T) {
	s, repo := harness(t)
	w := request(s, "POST", "/api/v1/memos", `{"content":"hello","pinned":true,"todayOn":"2026-12-29","remindAt":"2026-12-29T10:30:00.000Z"}`, testOp)
	if w.Code != 201 || !repo.input.Pinned || repo.input.TodayOn == nil || *repo.input.TodayOn != "2026-12-29" || repo.input.RemindAt == nil || *repo.input.RemindAt != "2026-12-29T10:30:00.000Z" {
		t.Fatalf("marker fields were not passed through: code=%d input=%+v body=%s", w.Code, repo.input, w.Body.String())
	}
	for _, body := range []string{
		`{"content":"hello","todayOn":"2026-13-40"}`,
		`{"content":"hello","todayOn":"2026-1-2"}`,
		`{"content":"hello","todayOn":"0000-01-01"}`,
		`{"content":"hello","remindAt":"tomorrow"}`,
		`{"content":"hello","remindAt":"0001-01-01T00:00:00Z"}`,
	} {
		w = request(s, "POST", "/api/v1/memos", body, testOp)
		if w.Code != 422 {
			t.Fatalf("invalid marker accepted: code=%d body=%s", w.Code, body)
		}
	}
	for _, patch := range []string{
		`{"baseVersion":"1","todayOn":"2026-13-40"}`,
		`{"baseVersion":"1","todayOn":"0000-01-01"}`,
		`{"baseVersion":"1","remindAt":"tomorrow"}`,
		`{"baseVersion":"1","remindAt":"0001-01-01T00:00:00Z"}`,
		`{"baseVersion":"1","pinned":"yes"}`,
	} {
		w = request(s, "PATCH", "/api/v1/memos/"+testID, patch, testOp)
		if w.Code != 422 {
			t.Fatalf("invalid marker patch accepted: code=%d body=%s", w.Code, patch)
		}
	}
	// 空字符串用于清空可空字段，应通过校验并进入存储层。
	w = request(s, "PATCH", "/api/v1/memos/"+testID, `{"baseVersion":"1","todayOn":"","remindAt":"","pinned":true}`, testOp)
	if w.Code != 200 {
		t.Fatalf("clearing marker fields rejected: code=%d body=%s", w.Code, w.Body.String())
	}
}
