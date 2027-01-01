/* 생활혜택 길라잡이 — 게시판
   ① 목록: 분류 탭 · 제목 검색 · 서버에 저장된 내 글 합치기
   ② 글 보기: post.html?id=… (Supabase에서 불러옴)
   ③ 글쓰기·수정·삭제: 비밀번호 한 번 확인 후 토큰으로 처리
   ④ 임시저장: 쓰던 글을 이 브라우저(localStorage lb_drafts_v1)에만 보관
   ※ 비밀번호는 파일에 넣지 않는다. 서버(Postgres 함수)에서만 확인한다. */
(function () {
  "use strict";

  var SB_URL = "https://likxgtawtilzclfrbeeh.supabase.co";
  var SB_KEY = "sb_publishable_4soOUZujPow2OiIXdPB7yw_7JPjKoOd";
  var TOKEN_KEY = "lb_write_token";
  var DRAFT_KEY = "lb_drafts_v1";   /* 임시저장 글 — 서버로 보내지 않는다 */
  var DRAFT_LIMIT = 30;             /* 보관하는 임시저장 글 최대 개수 */
  /* 입력이 멈춘 뒤 자동 저장까지 기다리는 시간(ms).
     미니앱은 저장값을 앱이 기기에 동기화하므로 조금 더 뜸하게 쓴다. */
  var DRAFT_DELAY = window.__PAGES ? 4000 : 2000;
  var state = { cat: "전체", editing: null, editingStatic: null, post: null, bound: false,
                staticSlug: null, staticOverride: null,
                draftId: null, draftSig: "", draftTimer: null, draftWarned: false };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function catLabel(c) { return c === "할인" ? "할인·감면" : c; }
  function catClass(c) {
    return c === "지원금" ? "b-grant" : (c === "정책홍보" ? "b-policy"
      : (c === "꿀팁" ? "b-tip" : "b-discount"));
  }
  var CATS = ["지원금", "할인", "정책홍보", "꿀팁"];

  /* ── 본문 이미지 ──
     ![설명](https://…)  또는  이미지 주소만 있는 한 줄을 <img>로 그린다.
     http(s):// 또는 / 로 시작하는 주소만 허용한다(javascript:·data: 차단).
     src·alt는 esc()로 이스케이프하고, 그림을 못 불러오면 주소 링크로 바꾼다. */
  var MD_IMG_RE = /!\[([^\]\n]*)\]\(([^)\s]+)\)/g;
  var IMG_EXT_RE = /\.(?:jpe?g|png|webp|gif|avif|svg)$/i;

  function isSafeUrl(url) {
    return /^(?:https?:\/\/|\/(?!\/))/i.test(String(url || "")) && !/[\s"'<>\\]/.test(String(url || ""));
  }

  function looksLikeImageUrl(url) {
    if (!isSafeUrl(url)) return false;
    var path = String(url).split("#")[0].split("?")[0];
    if (IMG_EXT_RE.test(path)) return true;
    if (/^https?:\/\/(?:[a-z0-9-]+\.)*supabase\.co\/storage\//i.test(url)) return true;
    if (/^https?:\/\/lh3\.googleusercontent\.com\//i.test(url)) return true;
    if (/^https?:\/\/drive\.google\.com\/uc\?/i.test(url)) return true;
    if (/^https?:\/\/(?:i\.)?imgur\.com\//i.test(url)) return true;
    return false;
  }

  function imgTag(url, alt) {
    return '<img class="lb-img" src="' + esc(url) + '" alt="' + esc(alt || "이미지") +
      '" loading="lazy" decoding="async" referrerpolicy="no-referrer">';
  }

  function imgFigure(url, alt) {
    var label = alt ? esc(alt) : "이미지";
    return '<figure class="lb-figure">' + imgTag(url, alt) +
      '<figcaption>이미지를 불러오지 못했습니다. <a href="' + esc(url) +
      '" target="_blank" rel="noopener nofollow">' + label + ' 원본 열기</a></figcaption></figure>';
  }

  /* 그림을 못 불러오면 깨진 아이콘 대신 주소 링크로 바꾼다(캡처 단계에서 잡는다). */
  document.addEventListener("error", function (e) {
    var t = e.target;
    if (!t || t.tagName !== "IMG" || !t.getAttribute("src")) return;
    if (t.className.indexOf("lb-img") === -1) return;
    var fig = t.parentNode;
    if (fig && fig.className && fig.className.indexOf("lb-figure") !== -1) {
      fig.className += " lb-figure-fail";
      return;
    }
    var alt = t.getAttribute("alt");
    var a = document.createElement("a");
    a.className = "lb-img-link";
    a.href = t.getAttribute("src");
    a.target = "_blank";
    a.rel = "noopener nofollow";
    a.textContent = alt && alt !== "이미지" ? alt : "이미지 주소 열기";
    if (t.parentNode) t.parentNode.replaceChild(a, t);
  }, true);

  /* ── 본문 서식 ──
     글쓰기 창에서 넣는 서식 토큰만 HTML로 바꾼다.
       **굵게**  *기울기*  ++밑줄++(__밑줄__)  ==형광펜==
       ## 머리글  ### 소제목  > 인용  - 목록
     원문은 먼저 esc()로 이스케이프한 뒤에만 토큰을 바꾸므로,
     본문에 쓴 <script> 같은 원시 태그는 절대 실행되지 않는다. */
  var INLINE_RE = /\*\*([^*\n]+?)\*\*|\*([^*\n]+?)\*|\+\+([^+\n]+?)\+\+|__([^_\n]+?)__|==(.+?)==/g;

  function inlineFormat(text) {
    /* 문단 안의 ![설명](주소)는 먼저 떼어 두었다가 서식 처리가 끝난 뒤 되돌려 놓는다. */
    var imgs = [];
    var work = String(text == null ? "" : text).replace(MD_IMG_RE, function (m, alt, url) {
      if (!looksLikeImageUrl(url)) return m;
      imgs.push(imgTag(url, alt));
      return "\u0000" + (imgs.length - 1) + "\u0000";
    });
    var out = esc(work);
    for (var pass = 0; pass < 4; pass++) {
      var next = out.replace(INLINE_RE, function (m, bold, italic, under1, under2, mark) {
        if (bold) return "<strong>" + bold + "</strong>";
        if (italic) return "<em>" + italic + "</em>";
        if (under1) return "<u>" + under1 + "</u>";
        if (under2) return "<u>" + under2 + "</u>";
        if (mark) return "<mark>" + mark + "</mark>";
        return m;
      });
      if (next === out) break;
      out = next;
    }
    if (imgs.length) {
      out = out.replace(/\u0000(\d+)\u0000/g, function (m, i) { return imgs[+i]; });
    }
    return out;
  }

  function renderBody(text) {
    var lines = String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n");
    var out = [];
    var para = [];

    function flush() {
      if (!para.length) return;
      var t = para.join("\n").replace(/^\n+|\n+$/g, "");
      para = [];
      if (t.trim()) out.push("<p>" + inlineFormat(t) + "</p>");
    }

    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { flush(); i++; continue; }
      if (/^###\s+/.test(line)) {
        flush();
        out.push("<h3>" + inlineFormat(line.replace(/^###\s+/, "")) + "</h3>");
        i++;
        continue;
      }
      if (/^##\s+/.test(line)) {
        flush();
        out.push("<h2>" + inlineFormat(line.replace(/^##\s+/, "")) + "</h2>");
        i++;
        continue;
      }
      if (/^>\s?/.test(line)) {
        flush();
        var quotes = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quotes.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        out.push("<blockquote>" + quotes.map(function (q) {
          return "<p>" + inlineFormat(q) + "</p>";
        }).join("") + "</blockquote>");
        continue;
      }
      if (/^-\s+/.test(line)) {
        flush();
        var items = [];
        while (i < lines.length && /^-\s+/.test(lines[i])) {
          items.push("<li>" + inlineFormat(lines[i].replace(/^-\s+/, "")) + "</li>");
          i++;
        }
        out.push("<ul>" + items.join("") + "</ul>");
        continue;
      }
      /* 이미지 한 줄 — ![설명](주소) 또는 이미지 주소만 있는 줄은 그림으로 그린다. */
      var mdImg = line.match(/^\s*!\[([^\]\n]*)\]\(([^)\s]+)\)\s*$/);
      if (mdImg && looksLikeImageUrl(mdImg[2])) {
        flush();
        out.push(imgFigure(mdImg[2], mdImg[1]));
        i++;
        continue;
      }
      var bareUrl = line.match(/^\s*(\S+)\s*$/);
      if (bareUrl && looksLikeImageUrl(bareUrl[1])) {
        flush();
        out.push(imgFigure(bareUrl[1], ""));
        i++;
        continue;
      }
      para.push(line);
      i++;
    }
    flush();
    return out.join("");
  }

  /* ── 서버 ── */
  /* 미니앱에서는 페이지가 바깥 네트워크에 닿지 못하므로, 같은 이름의 백엔드 라우트(api/…)로 보낸다. */
  function rpc(name, body) {
    var url = SB_URL + "/rest/v1/rpc/" + name;
    var headers = {
      "apikey": SB_KEY,
      "Authorization": "Bearer " + SB_KEY,
      "Content-Type": "application/json"
    };
    if (window.__PAGES) {
      url = "api/" + name;
      headers = { "Content-Type": "application/json" };
    }
    return fetch(url, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.text().then(function (t) {
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) { data = null; }
        if (!r.ok) {
          var msg = (data && (data.message || data.hint)) || "서버와 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.";
          throw new Error(msg);
        }
        return data;
      });
    }).catch(function (e) {
      if (e && e.message && /Failed to fetch|NetworkError|Load failed/i.test(e.message)) {
        throw new Error("서버와 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
      }
      throw e;
    });
  }

  /* 관리자 토큰을 두는 곳.
     미니앱(앱 탭)에서는 이 페이지의 localStorage가 곧 앱에 저장되는 값이라,
     토큰을 거기 두면 앱을 함께 보는 사람에게도 드러난다. 그래서 미니앱에서는
     앱을 켜 둔 동안만 남는 sessionStorage에 두고, 사이트는 예전처럼 localStorage에 둔다. */
  function tokenStore() {
    try {
      if (window.__PAGES && window.sessionStorage) return window.sessionStorage;
      return window.localStorage;
    } catch (e) { return null; }
  }
  function getToken() {
    try { var s = tokenStore(); return (s && s.getItem(TOKEN_KEY)) || ""; } catch (e) { return ""; }
  }
  function setToken(t) {
    try {
      var s = tokenStore();
      if (!s) return;
      if (t) s.setItem(TOKEN_KEY, t); else s.removeItem(TOKEN_KEY);
    } catch (e) {}
  }

  /* ── 관리자 UI 노출 ──
     일반 방문자에게는 글쓰기·수정·삭제 버튼을 보이지 않는다.
     미니앱(내 앱)이거나, 전용 주소(?write=1 / ?admin=1)로 들어왔거나,
     이 브라우저에 유효한 관리자 토큰이 있을 때만 보인다. */
  function writeModeRequested() {
    var v = (param("write") || param("admin") || "").toLowerCase();
    return v === "1" || v === "true" || v === "yes" || v === "on";
  }

  function showWriteUI() {
    $$("[data-lb-write]").forEach(function (b) {
      b.hidden = false;
      b.removeAttribute("hidden");
    });
  }

  function initAdminGate() {
    if (window.__PAGES) { showWriteUI(); return; }   /* 미니앱은 사용자 본인 앱 */
    if (writeModeRequested()) { showWriteUI(); return; }
    var t = getToken();
    if (!t) return;                                  /* 토큰 없음 → 계속 숨김 */
    rpc("living_me", { p_token: t }).then(function (ok) {
      if (ok) { showWriteUI(); loadAdminStats(); }
      else setToken("");
    }).catch(function () {});
  }

  /* ── 관리자 방문 현황 카드 ──
     관리자 토큰이 확인된 브라우저에서만 카드를 보여 주고, 서버 함수
     living_visit_admin_stats(토큰, 일수)로 최근 일별 방문을 받아 그린다.
     · 사이트: 토큰이 없거나 만료·무효면 카드는 계속 hidden이라 일반 방문자 화면과 같다.
     · 미니앱: 사용자 본인 앱이라 카드 자리를 늘 보여 주고, 토큰이 없으면 카드 안에서
       관리자 비밀번호를 한 번 확인한 뒤 숫자를 채운다(토큰은 앱을 켜 둔 동안만 남는다). */
  var ADMIN_DAYS = 14;

  function adms(name) {
    return $("[data-lb-admin-stats] [data-adm='" + name + "']");
  }

  function adminNum(n) {
    return (typeof n === "number" && isFinite(n)) ? n.toLocaleString("ko-KR") : "—";
  }

  function paintAdminStats(data) {
    var box = $("[data-lb-admin-stats]");
    if (!box || !data || typeof data !== "object") return;
    var today = +data.today || 0;
    var yest = +data.yesterday || 0;
    var last7 = +data.last7 || 0;
    var total = +data.total || 0;
    var posts = +data.posts || 0;
    function set(k, v) { var el = adms(k); if (el) el.textContent = v; }

    set("today", adminNum(today));
    set("today-d", "어제 " + adminNum(yest));

    var delta = adms("delta");
    if (delta) {
      var cls = "as-v as-v-delta";
      var d = today - yest;
      var txt;
      if (!yest) {
        txt = today > 0 ? "신규" : "—";
        if (today > 0) cls += " up";
      } else if (d > 0) {
        txt = "▲ " + Math.round(d / yest * 100) + "%";
        cls += " up";
      } else if (d < 0) {
        txt = "▼ " + Math.round(-d / yest * 100) + "%";
        cls += " down";
      } else {
        txt = "±0%";
      }
      delta.className = cls;
      delta.textContent = txt;
    }
    set("delta-d", "어제 " + adminNum(yest) + " → 오늘 " + adminNum(today));
    set("last7", adminNum(last7));
    set("avg7", (last7 / 7).toFixed(1).replace(/\.0$/, ""));
    set("total", adminNum(total));
    /* 전체 글 수는 게시판 목록이 실제 편수로 다시 맞춘다(정적 글 + 게시판 글).
       목록이 없는 화면에서만 서버 글 수를 쓴다. */
    if (posts && !$("[data-lb-board]")) set("posts", adminNum(posts));

    var daily = Array.isArray(data.daily) ? data.daily : [];
    var chart = adms("chart");
    if (chart && daily.length) {
      var max = 1;
      daily.forEach(function (d) { if ((+d.visits || 0) > max) max = +d.visits; });
      chart.style.setProperty("--n", daily.length);
      chart.innerHTML = daily.map(function (d, i) {
        var v = +d.visits || 0;
        var h = Math.max(2, Math.round(v / max * 100));
        var parts = String(d.day || "").split("-");
        var label = parts.length === 3 ? String(+parts[2]) : "";
        var title = parts.length === 3
          ? (+parts[1]) + "월 " + (+parts[2]) + "일 · " + v + "명"
          : v + "명";
        return '<div class="as-bar' + (i === daily.length - 1 ? " is-today" : "") +
          (v === 0 ? " is-zero" : "") + '"' +
          ' title="' + esc(title) + '" style="--h:' + h + '%">' +
          '<span class="as-bar-v">' + (v === 0 ? "" : v) + '</span>' +
          '<span class="as-bar-track"><i></i></span>' +
          '<span class="as-bar-l">' + esc(label) + '</span>' +
          "</div>";
      }).join("");
      chart.setAttribute("aria-label", "최근 " + daily.length + "일 일별 방문 막대 그래프. 오늘 " +
        today + "명, 어제 " + yest + "명, 최근 7일 " + last7 + "명, 누적 " + total + "명.");
    }
    box.setAttribute("data-adm-loaded", "1");
  }

  /* 카드의 두 모습: 숫자(타일·그래프·인기 글) / 비밀번호 확인(게이트). */
  function showAdminStatsFace(box) {
    var kpis = $(".as-kpis", box);
    var chartBox = $(".as-chart-box", box);
    var postsBox = $(".as-posts-box", box);
    var gate = $(".as-gate", box);
    if (kpis) kpis.hidden = false;
    if (chartBox) chartBox.hidden = false;
    if (postsBox) postsBox.hidden = false;
    if (gate) gate.hidden = true;
    adminGateNote(box, "");   /* 지난번 실패 문구가 남아 있지 않게 */
  }

  function adminGateNote(box, msg) {
    var el = adms("gate-msg");
    if (!el) return;
    el.textContent = msg || "";
    el.hidden = !msg;
  }

  function showAdminGate(box, msg) {
    if (!box) return;
    var kpis = $(".as-kpis", box);
    var chartBox = $(".as-chart-box", box);
    var postsBox = $(".as-posts-box", box);
    if (kpis) kpis.hidden = true;
    if (chartBox) chartBox.hidden = true;
    if (postsBox) postsBox.hidden = true;

    var gate = $(".as-gate", box);
    if (!gate) {
      gate = document.createElement("form");
      gate.className = "as-gate";
      gate.innerHTML =
        '<p class="as-gate-t">관리자 비밀번호를 한 번 확인하면 방문 현황이 보입니다.</p>' +
        '<div class="as-gate-row">' +
          '<input class="as-gate-pw" type="password" autocomplete="current-password" ' +
            'autocapitalize="none" autocorrect="off" spellcheck="false" ' +
            'aria-label="관리자 비밀번호" placeholder="관리자 비밀번호">' +
          '<button class="as-gate-btn" type="submit">확인</button>' +
        '</div>' +
        '<p class="as-gate-msg" data-adm="gate-msg" role="status" hidden></p>';
      gate.onsubmit = function (e) { e.preventDefault(); submitAdminGate(box); };
      box.appendChild(gate);
    }
    gate.hidden = false;
    adminGateNote(box, msg);
    box.hidden = false;
    box.removeAttribute("hidden");
  }

  function submitAdminGate(box) {
    var input = $(".as-gate-pw", box);
    var btn = $(".as-gate-btn", box);
    var pw = input ? String(input.value || "").replace(/^\s+|\s+$/g, "") : "";
    if (!pw) { adminGateNote(box, "관리자 비밀번호를 입력해 주세요."); return; }
    if (btn) btn.disabled = true;
    if (input) input.disabled = true;
    rpc("living_login", { p_pw: pw }).then(function (tok) {
      setToken(tok);
      showWriteUI();
      if (input) input.value = "";
      loadAdminStats();
    }).catch(function (e) {
      var m = (e && e.message) ? e.message : "비밀번호를 확인하지 못했습니다.";
      if (/비밀번호가 올바르지 않습니다/.test(m)) m += " — 영문 소문자·숫자·하이픈을 그대로 입력해 주세요(자동 대문자·한글 전환·앞뒤 공백 주의).";
      adminGateNote(box, m);
      if (input) { try { input.focus(); } catch (err) {} }
    }).then(function () {
      if (btn) btn.disabled = false;
      if (input) input.disabled = false;
    });
  }

  function loadAdminStats() {
    var box = $("[data-lb-admin-stats]");
    if (!box) return;
    var t = getToken();
    if (!t) {
      if (window.__PAGES) showAdminGate(box, "");   /* 미니앱: 카드 안에서 비밀번호 확인 */
      else box.hidden = true;                        /* 사이트 일반 방문자: 카드 숨김 */
      return;
    }
    var btn = adms("refresh");
    if (btn) btn.disabled = true;
    rpc("living_visit_admin_stats", { p_token: t, p_days: ADMIN_DAYS }).then(function (data) {
      if (!data || typeof data !== "object") {
        if (window.__PAGES) showAdminGate(box, "방문 현황을 받지 못했습니다. 새로고침을 눌러 주세요.");
        else box.hidden = true;
        return;
      }
      showAdminStatsFace(box);
      box.hidden = false;
      box.removeAttribute("hidden");
      paintAdminStats(data);
      loadPostViewStats(t);
    }).catch(function (e) {
      /* 이미 받아 둔 숫자가 있으면 그대로 남긴다. */
      if (box.getAttribute("data-adm-loaded")) return;
      var m = (e && e.message) ? e.message : "";
      if (/만료|비밀번호를 먼저|로그인/.test(m)) setToken("");   /* 만료·무효 토큰은 지우고 다시 확인받는다 */
      if (window.__PAGES) showAdminGate(box, m || "방문 현황을 받지 못했습니다.");
      else box.hidden = true;
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  /* ── 인기 글 TOP 10 (관리자 카드 안 · v1.6 2027-01-01) ──
     living_post_view_admin_stats(토큰, 7일) 결과를 탭(오늘 / 7일 / 누적)에 맞춰 그린다.
     · 집계가 하나도 없으면 가짜 숫자·임의 순위 없이 빈 상태 안내만 보여 준다.
     · 함수가 아직 서버에 없거나 실패해도 카드 안에서만 조용히 안내한다. */
  var PV_DAYS = 7;
  var PV_CATS = ["지원금", "할인", "정책홍보", "꿀팁"];
  var pvState = { data: null, tab: "today", error: "" };

  function pvRowsFor(tab) {
    var d = pvState.data || {};
    if (tab === "7d") return Array.isArray(d.range_top) ? d.range_top : [];
    if (tab === "total") return Array.isArray(d.total_top) ? d.total_top : [];
    return Array.isArray(d.today_top) ? d.today_top : [];
  }

  function pvShareFor(tab) {
    var d = pvState.data || {};
    var arr = tab === "today" ? d.today_category_share
            : (tab === "total" ? d.total_category_share : d.category_share);
    return Array.isArray(arr) ? arr : (Array.isArray(d.category_share) ? d.category_share : []);
  }

  function pvTotalFor(tab) {
    var d = pvState.data || {};
    if (tab === "7d") return +d.range_views || 0;
    if (tab === "total") return +d.total_tracked_views || 0;
    return +d.today_views || 0;
  }

  /* 정적 글 slug → post-<slug>.html / 게시판 글(p-<uuid>) → post.html?id=<uuid> */
  function pvSlugHref(slug) {
    slug = String(slug || "");
    if (/^p-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(slug)) {
      return hrefFor("post.html?id=" + slug.slice(2));
    }
    return hrefFor("post-" + slug + ".html");
  }

  function paintPostViewStats() {
    var box = $("[data-lb-admin-stats]");
    if (!box) return;
    var tabs = $("[data-adm='pv-tabs']", box);
    var list = $("[data-adm='pv-list']", box);
    var cats = $("[data-adm='pv-cats']", box);
    var empty = $("[data-adm='pv-empty']", box);
    if (!list || !empty) return;
    var d = pvState.data;
    if (!d) {
      if (tabs) tabs.hidden = true;
      list.hidden = true;
      list.innerHTML = "";
      if (cats) { cats.hidden = true; cats.innerHTML = ""; }
      empty.hidden = false;
      empty.textContent = pvState.error || "글별 조회수를 불러오는 중…";
      return;
    }
    if (!(+d.total_tracked_views || 0)) {
      if (tabs) tabs.hidden = true;
      list.hidden = true;
      list.innerHTML = "";
      if (cats) { cats.hidden = true; cats.innerHTML = ""; }
      empty.hidden = false;
      empty.textContent = "오늘(" + (d.today || kstDay()) + ")부터 글별 조회수를 쌓기 시작했어요. " +
        "방문이 모이면 인기 글 TOP 10이 자동으로 표시됩니다.";
      return;
    }
    empty.hidden = true;
    if (tabs) tabs.hidden = false;
    $$("[data-pv-tab]", box).forEach(function (b) {
      var on = b.getAttribute("data-pv-tab") === pvState.tab;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });

    var rows = pvRowsFor(pvState.tab);
    var max = 1;
    rows.forEach(function (r) { var v = +r.views || 0; if (v > max) max = v; });
    if (!rows.length) {
      list.hidden = true;
      list.innerHTML = "";
    } else {
      list.hidden = false;
      list.innerHTML = rows.slice(0, 10).map(function (r, i) {
        var v = +r.views || 0;
        var cat = r.category || "";
        var title = r.title || r.slug || "";
        var w = Math.max(4, Math.round(v / max * 100));
        return '<li class="pv-item">' +
          '<span class="pv-rank">' + (i + 1) + '</span>' +
          '<a class="pv-title" href="' + esc(pvSlugHref(r.slug)) + '">' +
            (cat ? '<span class="pv-cat" data-cat="' + esc(cat) + '">' + esc(catLabel(cat)) + '</span>' : '') +
            '<span class="pv-tt">' + esc(title) + '</span></a>' +
          '<span class="pv-num">' + num(v) + '회</span>' +
          '<span class="pv-bar" aria-hidden="true"><i style="--w:' + w + '%"></i></span>' +
        '</li>';
      }).join("");
    }

    /* 말머리별 비중 — 지금 고른 기간 기준 */
    if (cats) {
      var share = pvShareFor(pvState.tab);
      var byCat = {};
      var sum = 0;
      share.forEach(function (s) {
        var c = s && s.category === "할인·감면" ? "할인" : String((s && s.category) || "");
        byCat[c] = +((s && s.views) || 0);
        sum += +((s && s.views) || 0);
      });
      var tabName = pvState.tab === "today" ? "오늘"
                  : (pvState.tab === "total" ? "누적" : "최근 " + (+d.days || PV_DAYS) + "일");
      cats.hidden = false;
      cats.innerHTML = '<p class="pv-cats-t">' + tabName + ' 말머리별 비중 · 합계 ' + num(pvTotalFor(pvState.tab)) + '회</p>' +
        PV_CATS.map(function (c) {
          var v = byCat[c] || 0;
          var pct = sum ? Math.round(v / sum * 1000) / 10 : 0;
          return '<div class="pv-catrow">' +
            '<span class="pv-catname">' + esc(catLabel(c)) + '</span>' +
            '<span class="pv-catbar" aria-hidden="true"><i style="--w:' + pct + '%"></i></span>' +
            '<span class="pv-catnum">' + num(v) + '회 · ' + pct + '%</span>' +
          '</div>';
        }).join("");
    }
  }

  function loadPostViewStats(t) {
    if (!t) return;
    rpc("living_post_view_admin_stats", { p_token: t, p_days: PV_DAYS }).then(function (data) {
      if (!data || typeof data !== "object") return;
      pvState.data = data;
      pvState.error = "";
      paintPostViewStats();
    }).catch(function (e) {
      if (pvState.data) return;   /* 이미 받아 둔 목록이 있으면 그대로 둔다 */
      var m = (e && e.message) ? e.message : "";
      pvState.error = /만료|비밀번호를 먼저|로그인/.test(m)
        ? "관리자 확인이 끝나면 인기 글 TOP 10이 표시됩니다."
        : "글별 조회수 집계를 서버에서 불러오지 못했습니다. 잠시 후 새로고침해 주세요.";
      paintPostViewStats();
    });
  }

  function bindPvTabs() {
    $$("[data-lb-admin-stats] [data-pv-tab]").forEach(function (b) {
      b.onclick = function () {
        pvState.tab = b.getAttribute("data-pv-tab") || "today";
        paintPostViewStats();
      };
    });
  }

  function fmtDate(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "." + p(d.getMonth() + 1) + "." + p(d.getDate());
  }

  function hrefFor(page) { return (window.__PAGES ? "#route=" : "") + page; }

  function param(name) {
    var m = (location.search || "").match(new RegExp("[?&]" + name + "=([^&]*)"));
    if (m) return decodeURIComponent(m[1]);
    m = (location.hash || "").match(new RegExp("[?&]" + name + "=([^&&]*)"));
    return m ? decodeURIComponent(m[1]) : "";
  }

  /* ── 목록 (3D 클레이 홈, 2027-01-01 개편) ──
     ① 히어로 통합 검색(#q) · 분류 탭 · ‘더 보기’ 10편씩 · 인기 검색어
     ② 서버에 새로 올라온 글(living_posts)과 관리자가 고친 정적 글 수정본을 목록에 합친다
     ③ 하단 통계·관리자 카드의 글 수도 목록에 실제로 있는 글을 따른다 */
  var PAGE_SIZE = 10;   /* 한 번에 보여 줄 글 수 — ‘더 보기’를 누르면 10편씩 더 (2027-01-01) */
  var clayDocBound = false;

  /* ── 3D 클레이 홈 동작 (모바일 메뉴 · 포인터 틸트 · 스크롤 등장) ──
     미니앱은 홈 화면을 다시 그릴 때마다 __initBoard()를 부르므로
     이 함수도 initBoard() 안에서 새 DOM에 매번 다시 건다. */
  function initClayHome() {
    /* 모바일 메뉴 (≤860px) */
    var toggle = $(".menu-toggle");
    var nav = $("#nav");
    if (toggle && nav) {
      toggle.onclick = function () {
        var open = nav.classList.toggle("open");
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
      };
      nav.onclick = function (e) {
        var a = e.target && e.target.closest ? e.target.closest("a") : null;
        if (a) { nav.classList.remove("open"); toggle.setAttribute("aria-expanded", "false"); }
      };
    }
    if (!clayDocBound) {
      clayDocBound = true;
      document.addEventListener("click", function (e) {
        var n = $("#nav"), t = $(".menu-toggle");
        if (!n || !t || !n.classList.contains("open")) return;
        if (n.contains(e.target) || t.contains(e.target)) return;
        n.classList.remove("open");
        t.setAttribute("aria-expanded", "false");
      });
      document.addEventListener("keydown", function (e) {
        if (e.key !== "Escape") return;
        var n = $("#nav"), t = $(".menu-toggle");
        if (!n || !t || !n.classList.contains("open")) return;
        n.classList.remove("open");
        t.setAttribute("aria-expanded", "false");
      });
    }

    /* 3D 틸트 — 데스크톱·마우스 포인터에서만, 모션 줄이기 설정 존중 */
    var mqReduce = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    var mqFine = window.matchMedia ? window.matchMedia("(hover: hover) and (pointer: fine)") : null;
    function tiltEnabled() {
      if (mqReduce && mqReduce.matches) return false;
      if (mqFine && !mqFine.matches) return false;
      return window.innerWidth >= 900;
    }
    $$("[data-tilt]").forEach(function (el) {
      var raf = 0;
      el.addEventListener("pointermove", function (e) {
        if (!tiltEnabled()) return;
        var r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        var px = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
        var py = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(function () {
          el.style.setProperty("--rx", ((0.5 - py) * 7).toFixed(2) + "deg");
          el.style.setProperty("--ry", ((px - 0.5) * 9).toFixed(2) + "deg");
          el.style.setProperty("--mx", (px * 100).toFixed(1) + "%");
          el.style.setProperty("--my", (py * 100).toFixed(1) + "%");
          el.classList.add("is-tilting");
        });
      });
      el.addEventListener("pointerleave", function () {
        cancelAnimationFrame(raf);
        el.classList.remove("is-tilting");
        el.style.removeProperty("--rx");
        el.style.removeProperty("--ry");
      });
    });

    /* 스크롤 등장 */
    var reveals = $$(".reveal");
    if (reveals.length && "IntersectionObserver" in window && !(mqReduce && mqReduce.matches)) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
        });
      }, { rootMargin: "0px 0px -6% 0px", threshold: 0.04 });
      reveals.forEach(function (el) { io.observe(el); });
    } else {
      reveals.forEach(function (el) { el.classList.add("in"); });
    }
  }

  function initBoard() {
    var list = $("[data-lb-board]");
    if (!list) return;
    initClayHome();

    var input = $("#q");
    if (input && window.innerWidth <= 640 && !input.value) input.placeholder = "검색 (예: 아동수당)";
    var count = $("#board-count");
    var empty = $("#board-empty");
    var more = $("#board-more");
    var qchip = $("#board-qchip");
    var status = $("#search-status");
    var clear = $("#q-clear");
    var form = $("#search-form");
    var tabs = $$(".tabs .tab");
    var limit = PAGE_SIZE;
    var POPULAR = ["아동수당", "11번가", "연말정산", "최저임금", "청년월세"];
    var CAT_ORDER = ["지원금", "할인", "정책홍보", "꿀팁"];

    function query() { return (input && input.value || "").trim(); }

    function shownItems() {
      var q = query().toLowerCase();
      var out = [];
      $$("li", list).forEach(function (el) {
        var ok = state.cat === "전체" || el.getAttribute("data-cat") === state.cat;
        if (ok && q) {
          var hay = (el.getAttribute("data-keys") || "").toLowerCase();
          q.split(/\s+/).forEach(function (w) {
            if (ok && w && hay.indexOf(w) === -1) ok = false;
          });
        }
        if (ok) out.push(el);
      });
      return out;
    }

    function defaultCountText(rows) {
      var parts = ["전체 " + rows.length + "편"];
      CAT_ORDER.forEach(function (c) {
        var n = 0;
        rows.forEach(function (el) { if (el.getAttribute("data-cat") === c) n += 1; });
        parts.push(catLabel(c) + " " + n);
      });
      return parts.join(" · ");
    }

    function renderStatus(n) {
      if (!status) return;
      var q = query();
      if (!q) {
        status.innerHTML = "인기 검색어: " + POPULAR.map(function (w) {
          return '<button type="button" class="kw" data-q="' + esc(w) + '">' + esc(w) + "</button>";
        }).join('<span class="dash">·</span>');
        return;
      }
      if (n > 0) {
        status.innerHTML = "<b>‘" + esc(q) + "’</b> 검색 결과 <b>" + n + "편</b>" +
          '<a href="#board">결과 보기 ↓</a>';
      } else {
        status.innerHTML = "<b>‘" + esc(q) + "’</b> 검색 결과가 없습니다. 검색어를 줄이거나 다른 말로 찾아보세요.";
      }
    }

    function render() {
      var rows = $$("li", list);
      var sel = shownItems();
      var total = sel.length;
      var shown = sel.slice(0, limit);
      rows.forEach(function (el) { el.hidden = true; });
      shown.forEach(function (el) { el.hidden = false; });

      if (empty) empty.hidden = total !== 0;
      if (more) {
        var left = total - shown.length;
        more.hidden = left <= 0;
        if (left > 0) more.innerHTML = "더 보기 <span>남은 " + left + "편</span>";
      }
      var q = query();
      if (count) {
        if (q) {
          count.innerHTML = "‘" + esc(q) + "’ 검색 결과 <b>" + total + "편</b>" +
            (state.cat !== "전체" ? " · " + esc(catLabel(state.cat)) : "");
        } else if (state.cat !== "전체") {
          count.innerHTML = "‘" + esc(catLabel(state.cat)) + "’ <b>" + total + "편</b>";
        } else {
          count.textContent = defaultCountText(rows);
        }
      }
      if (qchip) {
        if (q) {
          qchip.hidden = false;
          qchip.innerHTML = "‘" + esc(q) + "’ <span class=\"x\" aria-hidden=\"true\">×</span>";
        } else {
          qchip.hidden = true;
        }
      }
      renderStatus(total);
      /* 하단 통계·관리자 카드의 글 수는 목록에 실제로 있는 글(정적 글 + 게시판 글, 중복 제외)을 따른다. */
      var footPosts = $("[data-visit='posts']");
      if (footPosts) footPosts.textContent = rows.length;
      var admPosts = $("[data-lb-admin-stats] [data-adm='posts']");
      if (admPosts) admPosts.textContent = rows.length;
    }

    function syncURL() {
      if (window.__PAGES) return;
      try {
        var url = new URL(location.href);
        if (state.cat === "전체") url.searchParams.delete("cat");
        else url.searchParams.set("cat", state.cat);
        url.searchParams.delete("page");
        history.replaceState(null, "", url.pathname + (url.search ? url.search : ""));
      } catch (e) {}
    }

    function setCat(cat, push) {
      state.cat = cat;
      if (push) limit = PAGE_SIZE;   /* 분류를 바꾸면 처음 10편부터 */
      tabs.forEach(function (t) {
        var on = t.getAttribute("data-cat") === cat;
        if (on) t.classList.add("is-on"); else t.classList.remove("is-on");
        t.setAttribute("aria-selected", on ? "true" : "false");
      });
      render();
      if (push) syncURL();
    }

    function setQuery(v, scroll) {
      if (input && input.value !== v) input.value = v;
      limit = PAGE_SIZE;
      if (clear) clear.hidden = !v;
      render();
      if (scroll) {
        var b = $("#board");
        if (b) b.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }

    tabs.forEach(function (t) {
      t.onclick = function () { setCat(t.getAttribute("data-cat"), true); };
    });
    if (input) {
      input.oninput = function () {
        limit = PAGE_SIZE;
        if (clear) clear.hidden = !input.value;
        render();
      };
      input.onkeydown = function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          var b = $("#board");
          if (b) b.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      };
    }
    if (clear) {
      clear.onclick = function () { setQuery("", false); if (input) input.focus(); };
    }
    if (form) {
      form.onsubmit = function (e) {
        e.preventDefault();
        var b = $("#board");
        if (b) b.scrollIntoView({ behavior: "smooth", block: "start" });
      };
    }
    if (status) {
      status.onclick = function (e) {
        var btn = e.target && e.target.closest ? e.target.closest(".kw") : null;
        if (btn) setQuery(btn.getAttribute("data-q") || "", true);
      };
    }
    if (more) {
      more.onclick = function () { limit += PAGE_SIZE; render(); };
    }
    if (qchip) {
      qchip.onclick = function () { setQuery("", false); if (input) input.focus(); };
    }

    var initial = param("cat");
    setCat(CATS.indexOf(initial) !== -1 ? initial : "전체", false);
    syncURL();   /* 범위를 벗은 ?cat= 값은 ‘전체’로 맞춰 주소를 고친다. */

    if (!list.getAttribute("data-lb-loaded")) {
      list.setAttribute("data-lb-loaded", "1");
      // 이미 정적 글로 옮긴 게시판 글은 서버 목록에서 빼서 두 번 보이지 않게 한다.
      var builtIds = {};
      Array.prototype.forEach.call(list.querySelectorAll("[data-post-id]"), function (r) {
        builtIds[r.getAttribute("data-post-id")] = 1;
      });
      rpc("living_list").then(function (rows) {
        if (rows && rows.length) {
          var frag = document.createDocumentFragment();
          rows.forEach(function (p) {
            if (builtIds[p.id]) return;
            var li = document.createElement("li");
            li.className = "board-row";
            li.setAttribute("data-cat", p.category);
            li.setAttribute("data-keys", p.title + " " + p.summary);
            li.setAttribute("data-date", p.created_at);
            li.innerHTML =
              '<a class="cat" href="' + esc(hrefFor("index.html?cat=" + encodeURIComponent(p.category))) + '">' + esc(catLabel(p.category)) + '</a>' +
              '<a class="title" href="' + esc(hrefFor("post.html?id=" + encodeURIComponent(p.id))) + '">' + esc(p.title) + '</a>' +
              '<time datetime="' + esc(p.created_at) + '">' + fmtDate(p.created_at) + '</time>';
            frag.appendChild(li);
          });
          list.insertBefore(frag, list.firstChild);
        }
        render();
      }).catch(function () { render(); });
      /* 관리자가 고친 정적 글은 게시판 목록의 제목·말머리도 수정본으로 맞춘다. */
      rpc("living_static_list").then(function (rows) {
        if (!rows || !rows.length) return;
        var edits = {};
        rows.forEach(function (r) { if (r && r.slug) edits[r.slug] = r; });
        $$("li[data-slug]", list).forEach(function (li) {
          var o = edits[li.getAttribute("data-slug")];
          if (!o) return;
          var t = li.querySelector(".title");
          if (t && o.title) t.textContent = o.title;
          var c = li.querySelector(".cat");
          if (c && o.category) {
            c.textContent = catLabel(o.category);
            c.setAttribute("href", hrefFor("index.html?cat=" + encodeURIComponent(o.category)));
          }
          if (o.category) li.setAttribute("data-cat", o.category);
          var keys = li.getAttribute("data-keys") || "";
          li.setAttribute("data-keys", (o.title || "") + " " + (o.summary || "") + " " + keys);
        });
        render();
      }).catch(function () {});
    }
  }

  /* ── 글 보기 ── */
  function initPost() {
    var root = $("[data-lb-view]");
    if (!root) return;
    var id = param("id");
    var titleEl = $("#lb-title");
    if (!id) return notFound("주소에 글 번호가 없습니다.");

    titleEl.textContent = "불러오는 중…";
    rpc("living_get", { p_id: id }).then(function (rows) {
      var p = rows && rows[0];
      if (!p) return notFound("글을 찾을 수 없습니다. 삭제되었거나 주소가 바뀌었습니다.");
      state.post = p;
      renderPost(p);
      checkOwner();
      /* 게시판에 직접 쓴 글: 글별 익명 조회수 1회(같은 탭·같은 날 중복 없음) */
      trackPostView("p-" + p.id, p.category, p.title);
    }).catch(function (e) {
      notFound(e && e.message ? e.message : "글을 불러오지 못했습니다.");
    });
  }

  function notFound(msg) {
    var art = $("#lb-article");
    if (!art) return;
    art.innerHTML = '<h1>글을 찾을 수 없습니다</h1><p class="lead">' + esc(msg || "") +
      '</p><p><a class="btn" href="index.html">게시판으로 이동</a></p>';
  }

  function renderPost(p) {
    var cat = catLabel(p.category);
    document.title = p.title + " | 생활혜택 길라잡이";
    $("#lb-cat").textContent = cat;
    var badge = $("#lb-badge");
    badge.textContent = cat;
    badge.className = "badge " + catClass(p.category);
    $("#lb-title").textContent = p.title;
    var d = $("#lb-date");
    d.textContent = fmtDate(p.created_at);
    d.setAttribute("datetime", p.created_at);
    if (p.updated_at && p.updated_at !== p.created_at) {
      var u = $("#lb-updated");
      u.textContent = fmtDate(p.updated_at);
      u.setAttribute("datetime", p.updated_at);
      $("#lb-updated-wrap").hidden = false;
    }
    $("#lb-summary").textContent = p.summary;
    $("#lb-body").innerHTML = renderBody(p.body);
    if (p.link) {
      var a = $("#lb-link");
      a.href = p.link;
      $("#lb-link-wrap").hidden = false;
    } else {
      $("#lb-link-wrap").hidden = true;
    }
    var edit = $("#lb-edit");
    var del = $("#lb-del");
    if (edit) edit.onclick = function () { openWrite(state.post); };
    if (del) del.onclick = function () { removePost(state.post); };
  }

  function checkOwner() {
    var owner = $("#lb-owner");
    if (!owner) return;
    var t = getToken();
    if (!t) { owner.hidden = true; return; }
    rpc("living_me", { p_token: t }).then(function (ok) {
      owner.hidden = !ok;
    }).catch(function () { owner.hidden = true; });
  }

  /* ── 정적 글(post-*.html) 수정 ──
     정적 글은 build.py가 만든 HTML이라 서버에 글이 없다. 관리자가 고치면
     Supabase living_static_edits(slug 기준)에 수정본을 저장하고, 이 페이지가
     그 수정본을 읽어 제목·말머리·본문을 바꿔 모든 방문자에게 보여 준다.
       · 수정·되돌리기 버튼은 관리자에게만 보인다(일반 방문자는 hidden).
       · 원문의 공식 링크·안내문(꼬리)은 그대로 두고 본문 덩이만 바꾼다.
       · 수정본이 없으면 정적 HTML 그대로다(서버가 없어도 글은 보인다). */
  function staticSource() {
    var el = document.getElementById("lb-static-src");
    if (!el) return null;
    try { return JSON.parse(el.textContent); } catch (e) { return null; }
  }

  function reloadPage() {
    if (window.__PAGES && window.__reload) { window.__reload(); return; }
    location.reload();
  }

  function paintStaticEdit(o) {
    var art = $("[data-lb-static]");
    if (!art || !o) return;
    var cat = catLabel(o.category);
    var badge = $("[data-lb-static-badge]", art);
    if (badge) { badge.textContent = cat; badge.className = "badge " + catClass(o.category); }
    var h1 = $("[data-lb-static-title]", art);
    if (h1 && o.title) h1.textContent = o.title;
    var crumb = $$(".breadcrumb > span", document);
    if (crumb.length) crumb[crumb.length - 1].textContent = o.title || "";
    if (o.title) document.title = o.title + " | 생활혜택 길라잡이";
    var desc = document.querySelector('meta[name="description"]');
    if (desc && o.summary) desc.setAttribute("content", String(o.summary).slice(0, 80));
    var box = $("[data-lb-static-content]", art);
    if (box) {
      var html = '<p class="lead">' + esc(o.summary) + '</p>' +
        '<div class="lb-body">' + renderBody(o.body) + '</div>';
      if (o.link && isSafeUrl(o.link)) {
        html += '<p class="lb-link-wrap"><a href="' + esc(o.link) +
          '" rel="noopener" target="_blank">공식 페이지 바로가기 ↗</a></p>';
      }
      box.innerHTML = html;
    }
    if (o.updated_at) {
      var t = $("[data-lb-static-time]", art);
      if (t) { t.textContent = fmtDate(o.updated_at); t.setAttribute("datetime", o.updated_at); }
      var wrap = $("[data-lb-static-updated]", art);
      if (wrap) { wrap.hidden = false; wrap.removeAttribute("hidden"); }
    }
    var note = $("[data-lb-static-note]", art);
    if (note) { note.hidden = false; note.removeAttribute("hidden"); }
    var rev = $("[data-lb-static-revert]", art);
    if (rev) { rev.hidden = false; rev.removeAttribute("hidden"); }
    state.staticOverride = o;
    if (state.staticSlug) trackPostView(state.staticSlug, o.category, o.title);
  }

  function initStaticPost() {
    var art = $("[data-lb-static]");
    if (!art) { state.staticSlug = null; state.staticOverride = null; return; }
    var slug = art.getAttribute("data-lb-static");
    state.staticSlug = slug;
    state.staticOverride = null;
    var editBtn = $("[data-lb-static-edit]", art);
    if (editBtn) editBtn.onclick = function () { openStaticEditor(slug); };
    var revBtn = $("[data-lb-static-revert]", art);
    if (revBtn) revBtn.onclick = function () { revertStatic(slug); };
    /* 일반 방문자에게는 버튼이 보이지 않는다. 관리자만 hidden을 뗀다. */
    var ownerBox = $("[data-lb-static-owner]", art);
    if (window.__PAGES || writeModeRequested()) {
      if (ownerBox) ownerBox.hidden = false;
    } else {
      var t = getToken();
      if (t && ownerBox) {
        rpc("living_me", { p_token: t }).then(function (ok) {
          if (ok) ownerBox.hidden = false; else setToken("");
        }).catch(function () {});
      }
    }
    rpc("living_static_get", { p_slug: slug }).then(function (rows) {
      var o = rows && rows[0];
      if (o) { state.staticOverride = o; paintStaticEdit(o); }
    }).catch(function () {});   /* 수정본 조회가 안 되어도 정적 HTML은 그대로 보인다 */
    /* 정적 글: 글별 익명 조회수 1회(같은 탭·같은 날 중복 없음) */
    var src = staticSource();
    if (src) trackPostView(slug, src.category, src.title);
  }

  function openStaticEditor(slug) {
    var o = state.staticOverride;
    var src = o ? { category: o.category, title: o.title, summary: o.summary,
                    body: o.body, link: o.link || "" }
                : staticSource();
    if (!src) {
      toast("이 글의 원문을 읽지 못했습니다. 새로고치고 다시 시도해 주세요.");
      return;
    }
    openWrite(null, { slug: slug, source: src });
  }

  function revertStatic(slug) {
    askConfirm(null, "이 글의 수정본을 지우고 원래 글 그대로 돌릴까요?", "되돌리기", function () {
      var t = getToken();
      rpc("living_static_delete", { p_token: t, p_slug: slug }).then(function () {
        toast("원래 글로 돌렸습니다.");
        setTimeout(reloadPage, 400);
      }).catch(function (e) {
        if (/만료|비밀번호/.test(e.message)) setToken("");
        toast(e.message || "되돌리지 못했습니다.");
      });
    });
  }

  function removePost(p) {
    if (!p) return;
    askDelete(function () {
      var t = getToken();
      rpc("living_delete", { p_token: t, p_id: p.id }).then(function () {
        go("index.html");
      }).catch(function (e) {
        if (/만료|비밀번호/.test(e.message)) setToken("");
        toast(e.message);
      });
    });
  }

  /* 확인 창: 미니앱에서는 window.confirm이 뜨지 않으므로 페이지 안에 직접 그린다. */
  function askDelete(onOk) {
    var box = document.createElement("div");
    box.className = "lb-confirm";
    box.innerHTML = '<div class="lb-confirm-box" role="alertdialog" aria-modal="true">' +
      '<p>이 글을 삭제할까요?<br><span>삭제한 글은 되돌릴 수 없습니다.</span></p>' +
      '<div><button type="button" class="btn ghost" data-cancel>취소</button>' +
      '<button type="button" class="btn lb-danger" data-ok>삭제</button></div></div>';
    document.body.appendChild(box);
    function close() { if (box.parentNode) box.parentNode.removeChild(box); }
    box.querySelector("[data-cancel]").onclick = close;
    box.addEventListener("click", function (e) { if (e.target === box) close(); });
    box.querySelector("[data-ok]").onclick = function () { close(); onOk(); };
  }

  function toast(text) {
    var el = document.createElement("div");
    el.className = "lb-toast";
    el.setAttribute("role", "alert");
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 4200);
  }

  function go(page) {
    if (window.__PAGES) { location.hash = "#route=" + page; return; }
    var a = document.createElement("a");
    a.href = page;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); }, 0);
  }

  /* ── 임시저장 ──
     작성 중인 말머리·제목·요약·본문(이미지 링크 포함)·공식 링크를 이 브라우저의
     localStorage(lb_drafts_v1)에만 보관한다. 서버로 보내지 않으므로 게시판 목록·
     sitemap.xml·RSS에는 절대 오르지 않고, ‘저장’으로 발행해야만 공개된다.
       · 입력이 2초쯤 멈추면 자동 저장(같은 임시저장본을 덮어쓴다)
       · ‘임시저장’ 버튼으로 바로 저장, 목록에서 ‘이어쓰기’/‘삭제’
       · 발행에 성공하면 그 임시저장본은 목록에서 지운다
       · 새로고침·창 닫기 후에도 남는다(같은 브라우저·같은 주소에서만) */
  function newDraftId() {
    return "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function draftsLoad() {
    try {
      var raw = window.localStorage ? localStorage.getItem(DRAFT_KEY) : "";
      var list = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(list)) return [];
      return list.filter(function (d) { return d && d.id && typeof d.title === "string"; });
    } catch (e) { return []; }
  }

  function draftsStore(list) {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(list));
      return true;
    } catch (e) { return false; }   /* 사생활 보호 모드·저장 공간 부족 */
  }

  function formData(dlg) {
    return {
      cat: $("#lb-d-cat", dlg).value,
      title: $("#lb-d-title", dlg).value,
      summary: $("#lb-d-summary", dlg).value,
      body: $("#lb-d-body", dlg).value,
      link: $("#lb-d-link", dlg).value
    };
  }

  function formSig(d) { return [d.cat, d.title, d.summary, d.body, d.link].join("\u0001"); }

  function formHasContent(d) {
    return (d.title.trim().length + d.summary.trim().length + d.body.trim().length) >= 2;
  }

  function draftTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return fmtDate(iso) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function draftMeta(d) {
    var bits = [draftTime(d.savedAt), catLabel(d.cat || "지원금")];
    var s = String(d.summary || d.body || "").replace(/\s+/g, " ").trim();
    if (s) bits.push(s.length > 30 ? s.slice(0, 30) + "…" : s);
    return bits.join(" · ");
  }

  function markSaved(dlg, iso, auto) {
    var el = $("#lb-d-saved", dlg);
    if (!el) return;
    el.textContent = iso ? (auto ? "자동 저장 " : "임시저장 ") + draftTime(iso).slice(11) : "";
  }

  function setDraftPanel(dlg, open) {
    var box = $("#lb-d-drafts", dlg);
    var btn = $("#lb-d-drafttoggle", dlg);
    if (!box) return;
    box.hidden = !open;
    if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) renderDrafts(dlg);
  }

  function renderDrafts(dlg) {
    var list = draftsLoad();
    var ul = $("#lb-d-draftlist", dlg);
    var count = $("#lb-d-draftcount", dlg);
    var empty = $("#lb-d-drafts-empty", dlg);
    if (count) count.textContent = String(list.length);
    if (empty) empty.hidden = list.length > 0;
    if (!ul) return;
    ul.innerHTML = "";
    list.forEach(function (d) {
      var li = document.createElement("li");
      li.className = "lb-draft";
      li.setAttribute("data-draft-id", d.id);
      li.innerHTML = '<button class="lb-draft-title" type="button" data-load>' +
        esc(String(d.title || "").trim() || "(제목 없음)") + '</button>' +
        '<p class="lb-draft-meta">' + esc(draftMeta(d)) + '</p>' +
        '<div class="lb-draft-acts">' +
        '<button class="btn ghost" type="button" data-load>이어쓰기</button>' +
        '<button class="lb-linkbtn" type="button" data-del>삭제</button>' +
        '</div>';
      $$("[data-load]", li).forEach(function (b) {
        b.onclick = function () { tryLoadDraft(dlg, d.id); };
      });
      $("[data-del]", li).onclick = function () { removeDraft(dlg, d.id); };
      ul.appendChild(li);
    });
  }

  /* 저장: 현재 입력값을 임시저장본으로 남긴다(있으면 덮어쓰기). 성공하면 true. */
  function saveDraft(dlg, auto) {
    var data = formData(dlg);
    var sig = formSig(data);
    if (!formHasContent(data)) {
      if (!auto) note(dlg, "제목이나 본문을 조금이라도 쓴 뒤에 임시저장할 수 있습니다.");
      return false;
    }
    if (auto && state.draftId && sig === state.draftSig) return true;   /* 바뀐 내용 없음 */
    var list = draftsLoad();
    var at = new Date().toISOString();
    var entry = null;
    for (var i = 0; i < list.length; i++) {
      if (state.draftId && list[i].id === state.draftId) { entry = list[i]; break; }
    }
    if (entry) {
      entry.savedAt = at;
      entry.cat = data.cat;
      entry.title = data.title;
      entry.summary = data.summary;
      entry.body = data.body;
      entry.link = data.link;
      entry.editingId = state.editing ? state.editing.id : null;
      entry.editingSlug = state.editingStatic || null;
    } else {
      entry = {
        id: newDraftId(), savedAt: at,
        cat: data.cat, title: data.title, summary: data.summary,
        body: data.body, link: data.link,
        editingId: state.editing ? state.editing.id : null,
        editingSlug: state.editingStatic || null
      };
      list.unshift(entry);
    }
    list.sort(function (a, b) { return String(b.savedAt).localeCompare(String(a.savedAt)); });
    if (list.length > DRAFT_LIMIT) list = list.slice(0, DRAFT_LIMIT);
    if (!draftsStore(list)) {
      /* 자동 저장이 실패할 때는 같은 안내를 반복하지 않고 한 번만 알린다. */
      if (!auto || !state.draftWarned) {
        note(dlg, "이 브라우저에 임시저장하지 못했습니다. 저장 공간이나 사생활 보호 모드를 확인해 주세요(내용은 화면에 그대로 있습니다).");
        state.draftWarned = true;
      }
      return false;
    }
    state.draftWarned = false;
    state.draftId = entry.id;
    state.draftSig = sig;
    markSaved(dlg, at, auto);
    renderDrafts(dlg);
    return true;
  }

  function queueDraftSave(dlg) {
    if (state.draftTimer) clearTimeout(state.draftTimer);
    state.draftTimer = setTimeout(function () {
      state.draftTimer = null;
      if (!dlg.open && !dlg.hasAttribute("open")) return;
      saveDraft(dlg, true);
    }, DRAFT_DELAY);
  }

  /* 창을 닫기 직전 — 아직 저장하지 않은 마지막 글자까지 임시저장한다. */
  function flushDraft(dlg) {
    if (state.draftTimer) { clearTimeout(state.draftTimer); state.draftTimer = null; }
    var data = formData(dlg);
    if (formHasContent(data) && formSig(data) !== state.draftSig) saveDraft(dlg, true);
  }

  function tryLoadDraft(dlg, id) {
    var cur = formData(dlg);
    if (state.draftId !== id && formHasContent(cur) && formSig(cur) !== state.draftSig) {
      askConfirm(dlg, "지금 쓰던 내용이 있습니다. 임시저장 글을 불러오면 지금 내용은 사라집니다.",
        "불러오기", function () { loadDraft(dlg, id); });
      return;
    }
    loadDraft(dlg, id);
  }

  function loadDraft(dlg, id) {
    var list = draftsLoad();
    var d = null;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) d = list[i];
    if (!d) { renderDrafts(dlg); return note(dlg, "임시저장 글을 찾을 수 없습니다."); }
    $("#lb-d-cat", dlg).value = CATS.indexOf(d.cat) !== -1 ? d.cat : "지원금";
    $("#lb-d-title", dlg).value = d.title || "";
    $("#lb-d-summary", dlg).value = d.summary || "";
    $("#lb-d-body", dlg).value = d.body || "";
    $("#lb-d-link", dlg).value = d.link || "";
    state.draftId = d.id;
    state.draftSig = formSig(formData(dlg));
    state.editing = d.editingId ? { id: d.editingId } : null;
    state.editingStatic = d.editingSlug || null;
    $("#lb-d-head", dlg).textContent = d.editingSlug ? "정적 글 수정 · 임시저장"
      : (d.editingId ? "글 수정 · 임시저장" : "글쓰기 · 임시저장");
    var dlgHint = $("#lb-d-statichint", dlg);
    if (dlgHint) dlgHint.hidden = !d.editingSlug;
    setBodyView(dlg, "edit", true);
    setDraftPanel(dlg, false);
    markSaved(dlg, d.savedAt, false);
    note(dlg, "임시저장 글을 불러왔습니다. 이어서 쓰고 ‘저장’을 누르면 발행됩니다.", true);
    $("#lb-d-title", dlg).focus();
  }

  function removeDraft(dlg, id) {
    askConfirm(dlg, "이 임시저장 글을 지울까요? 지운 글은 되돌릴 수 없습니다.", "지우기", function () {
      if (!draftsStore(draftsLoad().filter(function (d) { return d.id !== id; }))) {
        return note(dlg, "임시저장 글을 지우지 못했습니다. 저장 공간이나 사생활 보호 모드를 확인해 주세요.");
      }
      if (state.draftId === id) {
        /* 화면 내용은 그대로 두되, 곧바로 같은 임시저장본이 다시 생기지 않게 한다. */
        state.draftId = null;
        state.draftSig = formSig(formData(dlg));
        markSaved(dlg, "", true);
      }
      renderDrafts(dlg);
      toast("임시저장 글을 지웠습니다.");
    });
  }

  /* 확인 창 — 여는 창(글쓰기 dialog) 위에 붙여야 미니앱·모바일에서도 보인다. */
  function askConfirm(host, text, okText, onOk) {
    var box = document.createElement("div");
    box.className = "lb-confirm";
    box.innerHTML = '<div class="lb-confirm-box" role="alertdialog" aria-modal="true">' +
      '<p>' + esc(text) + '</p>' +
      '<div><button type="button" class="btn ghost" data-cancel>취소</button>' +
      '<button type="button" class="btn lb-danger" data-ok>' + esc(okText || "확인") + '</button></div></div>';
    (host && (host.open || host.hasAttribute("open")) ? host : document.body).appendChild(box);
    function close() { if (box.parentNode) box.parentNode.removeChild(box); }
    $("[data-cancel]", box).onclick = close;
    box.addEventListener("click", function (e) { if (e.target === box) close(); });
    $("[data-ok]", box).onclick = function () { close(); onOk(); };
  }

  /* ── 글쓰기 창 ── */
  var FMT_LINE = {
    h2: { prefix: "## ", ph: "제목", re: /^##\s+/ },
    h3: { prefix: "### ", ph: "소제목", re: /^###\s+/ },
    quote: { prefix: "> ", ph: "인용문", re: /^>\s?/ },
    list: { prefix: "- ", ph: "목록", re: /^-\s+/ }
  };
  var FMT_WRAP = {
    bold: [["**", "**"]],
    italic: [["*", "*"]],
    underline: [["++", "++"], ["__", "__"]],
    mark: [["==", "=="]]
  };
  var FMT_PH = { bold: "텍스트", italic: "텍스트", underline: "밑줄", mark: "형광펜" };
  var ANY_PREFIX = /^(?:#{2,3}\s+|>\s?|-\s+)/;

  function setRange(ta, a, b) {
    ta.focus();
    try { ta.setSelectionRange(a, b); } catch (e) {}
  }

  function renderPreview(dlg) {
    var ta = $("#lb-d-body", dlg);
    var pv = $("#lb-d-preview", dlg);
    if (!ta || !pv) return;
    var text = ta.value;
    pv.innerHTML = text.trim()
      ? renderBody(text)
      : '<p class="lb-preview-empty">본문을 입력하면 실제 발행 화면처럼 보입니다.</p>';
  }

  function setBodyView(dlg, view, noFocus) {
    var ta = $("#lb-d-body", dlg);
    var pv = $("#lb-d-preview", dlg);
    if (!ta || !pv) return;
    var preview = view === "preview";
    if (preview) renderPreview(dlg);
    ta.hidden = preview;
    pv.hidden = !preview;
    var editTab = $('[data-lb-view="edit"]', dlg);
    var prevTab = $('[data-lb-view="preview"]', dlg);
    var editor = $(".lb-editor", dlg);
    if (editor) editor.classList.toggle("is-preview", preview);
    if (editTab) editTab.setAttribute("aria-selected", preview ? "false" : "true");
    if (prevTab) prevTab.setAttribute("aria-selected", preview ? "true" : "false");
    if (!preview && !noFocus) ta.focus();
  }

  function applyFormat(dlg, kind) {
    var ta = $("#lb-d-body", dlg);
    if (!ta) return;
    if (kind === "image") { openImageBox(dlg); return; }
    setBodyView(dlg, "edit", true);
    var v = ta.value;
    var s = ta.selectionStart;
    var e = ta.selectionEnd;

    if (FMT_WRAP[kind]) {
      var sel = v.slice(s, e);
      var inner = sel || FMT_PH[kind];
      var unwrapped = false;
      /* 선택한 부분이 이미 같은 서식으로 감싸여 있으면 벗긴다. */
      FMT_WRAP[kind].forEach(function (pair) {
        if (unwrapped || !sel) return;
        var pre = pair[0], post = pair[1];
        if (v.slice(s - pre.length, s) === pre && v.slice(e, e + post.length) === post) {
          ta.value = v.slice(0, s - pre.length) + sel + v.slice(e + post.length);
          setRange(ta, s - pre.length, s - pre.length + sel.length);
          unwrapped = true;
        }
      });
      if (!unwrapped) {
        var pre2 = FMT_WRAP[kind][0][0], post2 = FMT_WRAP[kind][0][1];
        ta.value = v.slice(0, s) + pre2 + inner + post2 + v.slice(e);
        setRange(ta, s + pre2.length, s + pre2.length + inner.length);
      }
    } else {
      var cfg = FMT_LINE[kind];
      if (!cfg) return;
      var ls = v.lastIndexOf("\n", s - 1) + 1;
      var endPos = (e > s && v.charAt(e - 1) === "\n") ? e - 1 : e;
      var le = v.indexOf("\n", endPos);
      if (le === -1) le = v.length;
      var block = v.slice(ls, le);
      var lines = block.length ? block.split("\n") : [""];
      var allHave = lines.every(function (l) { return cfg.re.test(l); });
      if (allHave) {
        /* 같은 머리글이 이미 붙어 있으면 다시 눌렀을 때 벗긴다. */
        var removed = lines.map(function (l) { return l.replace(cfg.re, ""); }).join("\n");
        ta.value = v.slice(0, ls) + removed + v.slice(le);
        setRange(ta, ls, ls + removed.length);
      } else {
        var empty = lines.length === 1 && !lines[0].trim();
        var added = empty ? cfg.prefix + cfg.ph
          : lines.map(function (l) { return cfg.prefix + l.replace(ANY_PREFIX, ""); }).join("\n");
        ta.value = v.slice(0, ls) + added + v.slice(le);
        if (empty) {
          var from = ls + cfg.prefix.length;
          setRange(ta, from, from + cfg.ph.length);
        } else if (s === e) {
          setRange(ta, ls + added.length, ls + added.length);
        } else {
          setRange(ta, ls, ls + added.length);
        }
      }
    }
    queueDraftSave(dlg);   /* 버튼으로 고친 본문도 자동 임시저장 대상 */
    var pv = $("#lb-d-preview", dlg);
    if (pv && !pv.hidden) renderPreview(dlg);
    else ta.focus();
  }

  /* 이미지 넣기 — 브라우저 기본 입력창은 미니앱 화면에 뜨지 않으므로 페이지 안 입력창을 띄운다. */
  function openImageBox(dlg) {
    var ta = $("#lb-d-body", dlg);
    if (!ta) return;
    var sel = ta.value.slice(ta.selectionStart, ta.selectionEnd).trim();
    var box = document.createElement("div");
    box.className = "lb-confirm lb-imgask";
    box.innerHTML = '' +
      '<div class="lb-confirm-box" role="dialog" aria-modal="true" aria-label="이미지 넣기">' +
      '  <p><strong>이미지 넣기</strong><br><span>이미지 웹 주소를 붙여 넣으세요. 주소만 본문에 한 줄로 넣어도 그림으로 보입니다.</span></p>' +
      '  <label class="lb-field">이미지 주소<input class="lb-imgask-url" type="url" inputmode="url" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="https://..."></label>' +
      '  <label class="lb-field">설명 (선택)<input class="lb-imgask-alt" type="text" maxlength="120" placeholder="예: 청년월세 신청 안내"></label>' +
      '  <p class="lb-msg lb-imgask-msg" role="status" hidden></p>' +
      '  <div><button type="button" class="btn ghost" data-cancel>취소</button>' +
      '  <button type="button" class="btn" data-ok>넣기</button></div>' +
      '</div>';
    dlg.appendChild(box);   /* 열려 있는 글쓰기 창(dialog) 위에 띄운다 */
    var urlEl = $(".lb-imgask-url", box);
    var altEl = $(".lb-imgask-alt", box);
    if (sel && sel.length <= 120 && !/^https?:\/\//i.test(sel)) altEl.value = sel;

    function close() { if (box.parentNode) box.parentNode.removeChild(box); }
    function note2(text) {
      var m = $(".lb-imgask-msg", box);
      m.textContent = text;
      m.hidden = false;
    }
    function submit() {
      var url = (urlEl.value || "").trim();
      if (!url) { note2("이미지 주소를 붙여 넣어 주세요."); urlEl.focus(); return; }
      if (!isSafeUrl(url)) { note2("http:// 또는 https://로 시작하는 주소만 넣을 수 있습니다."); urlEl.focus(); return; }
      var alt = (altEl.value || "").trim();
      close();
      insertImageMarkdown(dlg, url, alt);
    }
    $("[data-cancel]", box).onclick = close;
    $("[data-ok]", box).onclick = submit;
    box.addEventListener("click", function (e) { if (e.target === box) close(); });
    box.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
      if (e.key === "Enter" && (e.target === urlEl || e.target === altEl)) {
        e.preventDefault(); e.stopPropagation(); submit();
      }
    });
    setTimeout(function () { urlEl.focus(); }, 30);
  }

  function insertImageMarkdown(dlg, url, alt) {
    var ta = $("#lb-d-body", dlg);
    if (!ta) return;
    setBodyView(dlg, "edit", true);
    var safeUrl = url.replace(/\s/g, "%20").replace(/\)/g, "%29").replace(/\(/g, "%28");
    var safeAlt = (alt || "").replace(/[\[\]\n]/g, " ").replace(/\s+/g, " ").trim() || "이미지";
    var md = "![" + safeAlt + "](" + safeUrl + ")";
    var v = ta.value;
    var s = ta.selectionStart;
    var e = ta.selectionEnd;
    var before = v.slice(0, s);
    var after = v.slice(e);
    /* 이미지가 문단 한가운데 붙지 않도록 앞뒤에 빈 줄을 둔다. */
    var pre = !before ? "" : (/\n{2}$/.test(before) ? "" : (/\n$/.test(before) ? "\n" : "\n\n"));
    var post = !after ? "" : (/^\n{2}/.test(after) ? "" : (/^\n/.test(after) ? "\n" : "\n\n"));
    ta.value = before + pre + md + post + after;
    var caret = before.length + pre.length + md.length;
    setRange(ta, caret, caret);
    queueDraftSave(dlg);   /* 이미지 줄을 넣은 본문도 자동 임시저장 대상 */
    var pv = $("#lb-d-preview", dlg);
    if (pv && !pv.hidden) renderPreview(dlg);
    else ta.focus();
  }

  function ensureDialog() {
    var dlg = $("#lb-dialog");
    if (dlg) return dlg;
    dlg = document.createElement("dialog");
    dlg.id = "lb-dialog";
    dlg.className = "lb-dialog";
    dlg.innerHTML = '' +
      '<form class="lb-form" method="dialog">' +
      '  <div class="lb-form-head"><h2 id="lb-d-head">글쓰기</h2>' +
      '    <div class="lb-form-head-acts">' +
      '      <button class="lb-draft-toggle" type="button" id="lb-d-drafttoggle" aria-expanded="false" aria-controls="lb-d-drafts">임시저장 <span id="lb-d-draftcount">0</span></button>' +
      '      <button class="lb-x" type="button" data-lb-close aria-label="닫기">×</button>' +
      '    </div></div>' +
      '  <div class="lb-drafts" id="lb-d-drafts" hidden>' +
      '    <p class="lb-drafts-title">임시저장한 글 <span id="lb-d-drafts-empty">아직 없습니다. 아래 ‘임시저장’을 누르면 이 브라우저에 보관됩니다.</span></p>' +
      '    <ul class="lb-draft-list" id="lb-d-draftlist"></ul>' +
      '  </div>' +
      '  <div class="lb-row">' +
      '    <label class="lb-field">말머리<select id="lb-d-cat"><option value="지원금">지원금</option><option value="할인">할인·감면</option><option value="정책홍보">정책홍보</option><option value="꿀팁">꿀팁</option></select></label>' +
      '    <label class="lb-field">공식 신청 링크 (선택)<input id="lb-d-link" type="url" placeholder="https://" autocomplete="off"></label>' +
      '  </div>' +
      '  <p class="lb-static-hint" id="lb-d-statichint" hidden>정적 글(post-*.html)의 수정본을 저장합니다. 저장하면 이 글 페이지와 게시판 목록에 바로 반영되고, 원문의 공식 링크·안내문은 그대로 남습니다.</p>' +
      '  <label class="lb-field">제목<input id="lb-d-title" type="text" maxlength="120" placeholder="예: 2027년 청년월세 신청 시작" required></label>' +
      '  <label class="lb-field">요약<input id="lb-d-summary" type="text" maxlength="400" placeholder="목록과 글 첫머리에 보일 한두 문장" required></label>' +
      '  <div class="lb-field lb-body-field">' +
      '    <span class="lb-flabel">본문</span>' +
      '    <div class="lb-editor">' +
      '      <div class="lb-toolbar" role="toolbar" aria-label="본문 서식">' +
      '        <button type="button" class="lb-fmt" data-lb-fmt="h2" title="머리글 제목 (## )"><span class="fx">H2</span>머리글</button>' +
      '        <button type="button" class="lb-fmt" data-lb-fmt="h3" title="소제목 (### )"><span class="fx">H3</span>소제목</button>' +
      '        <span class="lb-sep" aria-hidden="true"></span>' +
      '        <button type="button" class="lb-fmt" data-lb-fmt="bold" title="굵게 (**텍스트**)" aria-label="굵게"><b>B</b></button>' +
      '        <button type="button" class="lb-fmt" data-lb-fmt="italic" title="기울기 (*텍스트*)" aria-label="기울기"><i>I</i></button>' +
      '        <button type="button" class="lb-fmt" data-lb-fmt="underline" title="밑줄 (++텍스트++)" aria-label="밑줄"><u>U</u></button>' +
      '        <button type="button" class="lb-fmt lb-fmt-mark" data-lb-fmt="mark" title="형광펜 강조 (==텍스트==)">형광펜</button>' +
      '        <span class="lb-sep" aria-hidden="true"></span>' +
      '        <button type="button" class="lb-fmt" data-lb-fmt="quote" title="인용구 (> )">인용</button>' +
      '        <button type="button" class="lb-fmt" data-lb-fmt="list" title="글머리 목록 (- )">• 목록</button>' +
      '        <span class="lb-sep" aria-hidden="true"></span>' +
      '        <button type="button" class="lb-fmt" data-lb-fmt="image" title="이미지 넣기 (![설명](이미지 주소))">🖼️ 이미지</button>' +
      '      </div>' +
      '      <div class="lb-editor-tabs" role="tablist" aria-label="본문 보기">' +
      '        <button type="button" role="tab" id="lb-d-tab-edit" data-lb-view="edit" aria-selected="true" aria-controls="lb-d-body">편집</button>' +
      '        <button type="button" role="tab" id="lb-d-tab-preview" data-lb-view="preview" aria-selected="false" aria-controls="lb-d-preview">미리보기</button>' +
      '      </div>' +
      '      <textarea id="lb-d-body" placeholder="줄을 바꿔 문단을 나눌 수 있습니다. 위 버튼으로 제목·굵게·형광펜·이미지를 넣어 보세요."></textarea>' +
      '      <div class="lb-preview lb-body" id="lb-d-preview" role="tabpanel" aria-labelledby="lb-d-tab-preview" hidden></div>' +
      '    </div>' +
      '  </div>' +
      '  <div class="lb-auth" id="lb-d-auth">' +
      '    <label class="lb-field">글쓰기 비밀번호<input id="lb-d-pw" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="관리자 비밀번호"></label>' +
      '    <p class="lb-hint">한 번 확인하면 이 브라우저에서는 다시 입력하지 않아도 됩니다. <button class="lb-linkbtn" type="button" id="lb-d-pwshow" style="border:0;background:none;padding:0;font:inherit;color:#0b5a4a;cursor:pointer;text-decoration:underline">입력값 보기</button></p>' +
      '  </div>' +
      '  <div class="lb-auth" id="lb-d-pwchange" hidden>' +
      '    <label class="lb-field">현재 비밀번호<input id="lb-d-old" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false"></label>' +
      '    <label class="lb-field">새 비밀번호 (8자 이상)<input id="lb-d-new" type="password" autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck="false"></label>' +
      '    <p class="lb-hint"><button class="lb-linkbtn" type="button" id="lb-d-pwok" style="border:0;background:none;padding:0;font:inherit;color:#0b5a4a;cursor:pointer;text-decoration:underline">변경하기</button></p>' +
      '  </div>' +
      '  <p class="lb-msg" id="lb-d-msg" role="status" hidden></p>' +
      '  <div class="lb-form-foot">' +
      '    <button class="lb-linkbtn" type="button" id="lb-d-pwlink">비밀번호 변경</button>' +
      '    <span class="lb-saved" id="lb-d-saved" aria-live="polite"></span>' +
      '    <button class="btn ghost" type="button" id="lb-d-draft">임시저장</button>' +
      '    <button class="btn ghost" type="button" data-lb-close>닫기</button>' +
      '    <button class="btn" type="submit" id="lb-d-save">저장</button>' +
      '  </div>' +
      '</form>';
    document.body.appendChild(dlg);

    $$("[data-lb-close]", dlg).forEach(function (b) {
      b.onclick = function () { flushDraft(dlg); closeDialog(dlg); };
    });
    /* Esc로 닫아도 마지막 입력까지 임시저장한다(showModal 기본 동작). */
    dlg.addEventListener("cancel", function () { flushDraft(dlg); });
    $("#lb-d-draft", dlg).onclick = function () {
      if (saveDraft(dlg, false)) {
        note(dlg, "임시저장했습니다. ‘글쓰기’를 다시 열면 위 ‘임시저장’ 목록에서 이어서 쓸 수 있습니다.", true);
        setDraftPanel(dlg, true);
      }
    };
    $("#lb-d-drafttoggle", dlg).onclick = function () {
      setDraftPanel(dlg, $("#lb-d-drafts", dlg).hidden);
    };
    ["lb-d-title", "lb-d-summary", "lb-d-body", "lb-d-link"].forEach(function (id) {
      var el = $("#" + id, dlg);
      if (el) el.addEventListener("input", function () { queueDraftSave(dlg); });
    });
    $("#lb-d-cat", dlg).addEventListener("change", function () { queueDraftSave(dlg); });
    $("#lb-d-pwlink", dlg).onclick = function () {
      var box = $("#lb-d-pwchange", dlg);
      box.hidden = !box.hidden;
      if (!box.hidden) $("#lb-d-old", dlg).focus();
    };
    $("#lb-d-pwshow", dlg).onclick = function () {
      var i = $("#lb-d-pw", dlg);
      i.type = i.type === "password" ? "text" : "password";
      this.textContent = i.type === "password" ? "입력값 보기" : "가리기";
    };
    $("#lb-d-pwok", dlg).onclick = function () { changePassword(dlg); };
    $$("[data-lb-fmt]", dlg).forEach(function (b) {
      b.onmousedown = function (e) { e.preventDefault(); };  /* 누를 때 본문 선택이 풀리지 않게 */
      b.onclick = function () { applyFormat(dlg, b.getAttribute("data-lb-fmt")); };
    });
    $$("[data-lb-view]", dlg).forEach(function (b) {
      b.onclick = function () { setBodyView(dlg, b.getAttribute("data-lb-view")); };
    });
    $("#lb-d-body", dlg).addEventListener("input", function () {
      var pv = $("#lb-d-preview", dlg);
      if (pv && !pv.hidden) renderPreview(dlg);
    });
    $("#lb-d-body", dlg).addEventListener("keydown", function (e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      var map = { b: "bold", i: "italic", u: "underline" };
      var kind = map[(e.key || "").toLowerCase()];
      if (kind) { e.preventDefault(); applyFormat(dlg, kind); }
    });
    $("form", dlg).onsubmit = function (e) {
      e.preventDefault();
      savePost(dlg);
    };
    return dlg;
  }

  function openWrite(post, staticTarget) {
    var dlg = ensureDialog();
    state.editing = post || null;
    state.editingStatic = staticTarget ? staticTarget.slug : null;
    var src = post || (staticTarget && staticTarget.source) || null;
    $("#lb-d-head", dlg).textContent = staticTarget ? "정적 글 수정" : (post ? "글 수정" : "글쓰기");
    $("#lb-d-cat", dlg).value = src && CATS.indexOf(src.category) !== -1 ? src.category : "지원금";
    $("#lb-d-title", dlg).value = src ? src.title : "";
    $("#lb-d-summary", dlg).value = src ? src.summary : "";
    $("#lb-d-body", dlg).value = src ? src.body : "";
    $("#lb-d-link", dlg).value = src && src.link ? src.link : "";
    var hint = $("#lb-d-statichint", dlg);
    if (hint) { hint.hidden = !staticTarget; if (!staticTarget) hint.setAttribute("hidden", ""); }
    /* 새 글쓰기·수정을 열 때마다 임시저장 상태를 새로 잡는다. */
    state.draftId = null;
    state.draftSig = formSig(formData(dlg));
    if (state.draftTimer) { clearTimeout(state.draftTimer); state.draftTimer = null; }
    markSaved(dlg, "", true);
    renderDrafts(dlg);
    /* 임시저장한 글이 있으면 새 글 화면에서 목록을 먼저 보여 준다(이어쓰기·삭제). */
    setDraftPanel(dlg, !post && draftsLoad().length > 0);
    $("#lb-d-msg", dlg).hidden = true;
    $("#lb-d-pwchange", dlg).hidden = true;
    $("#lb-d-auth", dlg).hidden = !!getToken();
    if (!getToken()) $("#lb-d-pw", dlg).value = "";
    $("#lb-d-pw", dlg).type = "password";
    var showBtn = $("#lb-d-pwshow", dlg);
    if (showBtn) showBtn.textContent = "입력값 보기";
    setBodyView(dlg, "edit", true);
    $("#lb-d-save", dlg).disabled = false;
    if (typeof dlg.showModal === "function") { try { dlg.showModal(); } catch (e) { dlg.setAttribute("open", ""); } }
    else { dlg.setAttribute("open", ""); }
    setTimeout(function () { $("#lb-d-title", dlg).focus(); }, 40);
  }

  function closeDialog(dlg) {
    dlg = dlg || $("#lb-dialog");
    if (!dlg) return;
    if (typeof dlg.close === "function") { try { dlg.close(); } catch (e) { dlg.removeAttribute("open"); } }
    else { dlg.removeAttribute("open"); }
  }

  function note(dlg, text, ok) {
    var el = $("#lb-d-msg", dlg);
    el.textContent = text;
    el.className = "lb-msg" + (ok ? " ok" : "");
    el.hidden = !text;
  }

  function savePost(dlg) {
    var cat = $("#lb-d-cat", dlg).value;
    var title = $("#lb-d-title", dlg).value.trim();
    var summary = $("#lb-d-summary", dlg).value.trim();
    var body = $("#lb-d-body", dlg).value.trim();
    var link = $("#lb-d-link", dlg).value.trim();
    var pw = $("#lb-d-pw", dlg).value.trim();   /* 휴대폰에서 앞뒤 공백이 붙는 경우를 걸러 낸다 */

    if (title.length < 2) return note(dlg, "제목을 입력해 주세요.");
    if (summary.length < 2) return note(dlg, "요약을 입력해 주세요.");
    if (body.length < 2) return note(dlg, "본문을 입력해 주세요.");
    if (link && !/^https?:\/\//i.test(link)) return note(dlg, "링크는 http:// 또는 https://로 시작해야 합니다.");

    var t = getToken();
    var job = t ? Promise.resolve(t) : (pw ? rpc("living_login", { p_pw: pw }) : Promise.reject(new Error("글쓰기 비밀번호를 입력해 주세요.")));
    var editingStatic = state.editingStatic || null;
    $("#lb-d-save", dlg).disabled = true;
    note(dlg, "저장 중…", true);

    job.then(function (tok) {
      setToken(tok);
      showWriteUI();
      loadAdminStats();
      /* 정적 글 수정은 living_static_edits(slug)에, 게시판 글은 living_posts에 저장한다. */
      if (editingStatic) {
        return rpc("living_static_save", {
          p_token: tok,
          p_slug: editingStatic,
          p_category: cat,
          p_title: title,
          p_summary: summary,
          p_body: body,
          p_link: link
        }).then(function () {
          return { static: true, slug: editingStatic };
        });
      }
      return rpc("living_save", {
        p_token: tok,
        p_id: state.editing ? state.editing.id : null,
        p_category: cat,
        p_title: title,
        p_summary: summary,
        p_body: body,
        p_link: link
      }).then(function (id) { return { static: false, id: id }; });
    }).then(function (res) {
      /* 발행에 성공했으니 이 임시저장본은 목록에서 지운다(공개 글과 임시저장본이 겹치지 않게). */
      if (state.draftId) {
        draftsStore(draftsLoad().filter(function (d) { return d.id !== state.draftId; }));
      }
      state.draftId = null;
      state.draftSig = "";
      if (state.draftTimer) { clearTimeout(state.draftTimer); state.draftTimer = null; }
      renderDrafts(dlg);
      markSaved(dlg, "", true);
      note(dlg, "저장했습니다.", true);
      var wasEditing = !!state.editing;
      state.editingStatic = null;
      setTimeout(function () {
        closeDialog(dlg);
        if (res.static) { reloadPage(); return; }
        if (wasEditing) {
          if (window.__PAGES || $("[data-lb-view]")) {
            if (window.__PAGES) location.hash = "#route=post.html?id=" + res.id;
            else location.reload();
          } else { go("post.html?id=" + res.id); }
        } else {
          go("post.html?id=" + res.id);
        }
      }, 350);
    }).catch(function (e) {
      $("#lb-d-save", dlg).disabled = false;
      if (/만료|비밀번호를 먼저/.test(e.message)) {
        setToken("");
        $("#lb-d-auth", dlg).hidden = false;
        $("#lb-d-pw", dlg).focus();
      }
      var m = e.message || "저장하지 못했습니다.";
      if (/비밀번호가 올바르지 않습니다/.test(m)) m += " — 영문 소문자·숫자·하이픈을 그대로 입력해 주세요(자동 대문자·한글 전환·앞뒤 공백 주의).";
      note(dlg, m);
    });
  }

  function changePassword(dlg) {
    var oldp = $("#lb-d-old", dlg).value.trim();
    var np = $("#lb-d-new", dlg).value.trim();
    if (np.length < 8) return note(dlg, "새 비밀번호는 8자 이상으로 정해 주세요.");
    rpc("living_change_pw", { p_old: oldp, p_new: np }).then(function (tok) {
      setToken(tok);
      showWriteUI();
      loadAdminStats();
      $("#lb-d-old", dlg).value = "";
      $("#lb-d-new", dlg).value = "";
      $("#lb-d-pwchange", dlg).hidden = true;
      $("#lb-d-auth", dlg).hidden = true;
      note(dlg, "비밀번호를 바꿨습니다. 이 브라우저는 계속 로그인 상태입니다.", true);
    }).catch(function (e) {
      var m = e.message || "바꾸지 못했습니다.";
      if (/비밀번호가 올바르지 않습니다/.test(m)) m += " — 영문 소문자·숫자·하이픈을 그대로 입력해 주세요(자동 대문자·한글 전환·앞뒤 공백 주의).";
      note(dlg, m);
    });
  }

  /* ── 하단 방문 통계 ──
     footer의 한 줄: 오늘 방문 · 누적 방문 · 전체 글 N편.
     - 브라우저(기기)마다 하루 한 번만 카운트한다(한국 시간 날짜 기준, localStorage).
     - navigator.webdriver 등 자동화·봇은 카운트하지 않고 조회만 한다.
     - 미니앱은 <main>만 담아 footer가 없고 바깥 서버에도 직접 닿지 못하므로 건너뛴다. */
  var VISIT_KEY = "lb_visit_day_v1";   /* 마지막으로 카운트한 한국 날짜 YYYY-MM-DD */

  function kstDay() {
    var d = new Date(Date.now() + 9 * 3600 * 1000);
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate());
  }

  function isAutomated() {
    try {
      if (navigator.webdriver) return true;
      var ua = navigator.userAgent || "";
      return /bot|crawl|spider|slurp|bingpreview|headless|phantom|python-requests|curl\//i.test(ua);
    } catch (e) { return false; }
  }

  function visitedToday(day) {
    try { return localStorage.getItem(VISIT_KEY) === day; } catch (e) { return false; }
  }

  function markVisited(day) {
    try { localStorage.setItem(VISIT_KEY, day); } catch (e) {}
  }

  function num(n) {
    return (typeof n === "number" && isFinite(n)) ? n.toLocaleString("ko-KR") : "—";
  }

  function paintVisits(data) {
    if (!data || typeof data !== "object") return;
    var t = $("[data-visit='today']");
    var a = $("[data-visit='total']");
    if (t) t.textContent = num(data.today);
    if (a) a.textContent = num(data.total);
  }

  /* ── 글별 익명 조회수 (v1.6, 2027-01-01) ──
     글 상세를 연 브라우저 수만 센다. IP·쿠키·브라우저 지문은 보내거나 저장하지 않는다.
     · 같은 탭(세션)에서 같은 날 같은 글은 sessionStorage 키 lb_pv_<slug>_<YYYY-MM-DD>로 한 번만 센다.
     · 자동화(navigator.webdriver)·봇 UA·미니앱(내 앱 미리보기)은 세지 않는다.
     · 함수가 아직 서버에 없거나 실패해도 화면·콘솔에 아무 오류도 내지 않는다(조용히 버린다). */
  var PV_KEY = "lb_pv_";
  var PV_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,119}$/;

  function trackPostView(slug, category, title) {
    try {
      if (window.__PAGES || isAutomated()) return;
      slug = String(slug || "").toLowerCase();
      if (!PV_SLUG_RE.test(slug)) return;
      var day = kstDay();
      var key = PV_KEY + slug + "_" + day;
      var s = window.sessionStorage;
      try {
        if (!s) return;
        if (s.getItem(key)) return;
        s.setItem(key, "1");
      } catch (e) { return; }
      rpc("living_post_view_hit", {
        p_slug: slug,
        p_category: category || null,
        p_title: title ? String(title).slice(0, 120) : null,
        p_ua: String(navigator.userAgent || "").slice(0, 300)
      }).catch(function () {
        try { s.removeItem(key); } catch (e) {}   /* 실패한 조회는 다음 방문에 다시 셀 수 있게 */
      });
    } catch (e) {}
  }

  function initFooterStats() {
    var box = $("[data-lb-stats]");
    if (!box || window.__PAGES) return;
    var day = kstDay();
    var countVisit = !visitedToday(day) && !isAutomated();
    rpc("living_visit_hit", { p_count_visit: countVisit }).then(function (data) {
      if (countVisit) markVisited(day);
      paintVisits(data);
    }).catch(function () {
      /* 증가 요청이 실패해도 조회는 한 번 더 시도한다(숫자만 보여 준다). */
      if (!countVisit) return;
      rpc("living_visit_hit", { p_count_visit: false }).then(paintVisits).catch(function () {});
    });
  }

  /* ── 시작 ── */
  function bindWriteButtons() {
    $$("[data-lb-write]").forEach(function (b) {
      b.onclick = function (e) { e.preventDefault(); openWrite(null); };
    });
  }

  function bindAdminStats() {
    var btn = $("[data-lb-admin-stats] [data-adm='refresh']");
    if (btn) btn.onclick = function () { loadAdminStats(); };
    bindPvTabs();
    loadAdminStats();
  }

  function init() {
    initAdminGate();
    bindWriteButtons();
    bindAdminStats();
    initBoard();
    initPost();
    initStaticPost();
    initFooterStats();
  }

  window.LivingBoard = { init: init, openWrite: openWrite, initPost: initPost, renderBody: renderBody };
  window.__initBoard = initBoard;
  window.__bindAdminStats = bindAdminStats;   /* 미니앱 라우터가 화면을 다시 그린 뒤 카드를 다시 잇는다 */
  window.__initPost = initPost;
  window.__initStaticPost = initStaticPost;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
