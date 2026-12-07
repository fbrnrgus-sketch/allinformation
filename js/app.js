/* 생활혜택 길라잡이 — 게시판
   ① 목록: 분류 탭 · 제목 검색 · 서버에 저장된 내 글 합치기
   ② 글 보기: post.html?id=… (Supabase에서 불러옴)
   ③ 글쓰기·수정·삭제: 비밀번호 한 번 확인 후 토큰으로 처리
   ※ 비밀번호는 파일에 넣지 않는다. 서버(Postgres 함수)에서만 확인한다. */
(function () {
  "use strict";

  var SB_URL = "https://likxgtawtilzclfrbeeh.supabase.co";
  var SB_KEY = "sb_publishable_4soOUZujPow2OiIXdPB7yw_7JPjKoOd";
  var TOKEN_KEY = "lb_write_token";
  var state = { cat: "전체", editing: null, post: null, bound: false };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function catLabel(c) { return c === "할인" ? "할인·감면" : c; }
  function catClass(c) {
    return c === "지원금" ? "b-grant" : (c === "정책홍보" ? "b-policy" : "b-discount");
  }
  var CATS = ["지원금", "할인", "정책홍보"];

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

  function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; } }
  function setToken(t) {
    try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch (e) {}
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
      if (ok) showWriteUI();
      else setToken("");
    }).catch(function () {});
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

  /* ── 목록 ── */
  function initBoard() {
    var list = $("[data-lb-board]");
    if (!list) return;
    var input = $("#f-q");
    var count = $("#f-count");
    var empty = $("#f-empty");
    var tabs = $$(".tabs .tab");

    function render() {
      var items = $$("li", list);
      var q = (input && input.value || "").trim().toLowerCase();
      var n = 0;
      items.forEach(function (el) {
        var ok = state.cat === "전체" || el.getAttribute("data-cat") === state.cat;
        if (ok && q) {
          var hay = (el.getAttribute("data-keys") || "").toLowerCase();
          q.split(/\s+/).forEach(function (w) {
            if (ok && w && hay.indexOf(w) === -1) ok = false;
          });
        }
        el.hidden = !ok;
        if (ok) n += 1;
      });
      if (count) {
        count.textContent = n === items.length
          ? "전체 " + items.length + "편"
          : n + "편 / 전체 " + items.length + "편";
      }
      if (empty) empty.hidden = n !== 0;
    }

    function setCat(cat, push) {
      state.cat = cat;
      tabs.forEach(function (t) {
        t.setAttribute("aria-selected", t.getAttribute("data-cat") === cat ? "true" : "false");
      });
      render();
      if (push && !window.__PAGES) {
        try {
          var url = new URL(location.href);
          if (cat === "전체") url.searchParams.delete("cat");
          else url.searchParams.set("cat", cat);
          history.replaceState(null, "", url.pathname + (url.search ? url.search : ""));
        } catch (e) {}
      }
    }

    tabs.forEach(function (t) {
      t.onclick = function () { setCat(t.getAttribute("data-cat"), true); };
    });
    if (input) {
      input.oninput = render;
      input.onkeydown = function (e) { if (e.key === "Enter") e.preventDefault(); };
    }

    var initial = param("cat");
    setCat(CATS.indexOf(initial) !== -1 ? initial : "전체", false);

    if (!list.getAttribute("data-lb-loaded")) {
      list.setAttribute("data-lb-loaded", "1");
      rpc("living_list").then(function (rows) {
        if (rows && rows.length) {
          var frag = document.createDocumentFragment();
          rows.forEach(function (p) {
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
    var body = $("#lb-body");
    body.innerHTML = "";
    String(p.body || "").split(/\n{2,}/).forEach(function (block) {
      if (!block.trim()) return;
      var el = document.createElement("p");
      el.textContent = block.replace(/\n+$/, "");
      body.appendChild(el);
    });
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

  /* ── 글쓰기 창 ── */
  function ensureDialog() {
    var dlg = $("#lb-dialog");
    if (dlg) return dlg;
    dlg = document.createElement("dialog");
    dlg.id = "lb-dialog";
    dlg.className = "lb-dialog";
    dlg.innerHTML = '' +
      '<form class="lb-form" method="dialog">' +
      '  <div class="lb-form-head"><h2 id="lb-d-head">글쓰기</h2>' +
      '    <button class="lb-x" type="button" data-lb-close aria-label="닫기">×</button></div>' +
      '  <div class="lb-row">' +
      '    <label class="lb-field">말머리<select id="lb-d-cat"><option value="지원금">지원금</option><option value="할인">할인·감면</option><option value="정책홍보">정책홍보</option></select></label>' +
      '    <label class="lb-field">공식 신청 링크 (선택)<input id="lb-d-link" type="url" placeholder="https://" autocomplete="off"></label>' +
      '  </div>' +
      '  <label class="lb-field">제목<input id="lb-d-title" type="text" maxlength="120" placeholder="예: 2027년 청년월세 신청 시작" required></label>' +
      '  <label class="lb-field">요약<input id="lb-d-summary" type="text" maxlength="400" placeholder="목록과 글 첫머리에 보일 한두 문장" required></label>' +
      '  <label class="lb-field">본문<textarea id="lb-d-body" placeholder="줄을 바꿔 문단을 나눌 수 있습니다." required></textarea></label>' +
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
      '    <button class="btn ghost" type="button" data-lb-close>취소</button>' +
      '    <button class="btn" type="submit" id="lb-d-save">저장</button>' +
      '  </div>' +
      '</form>';
    document.body.appendChild(dlg);

    $$("[data-lb-close]", dlg).forEach(function (b) {
      b.onclick = function () { closeDialog(dlg); };
    });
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
    $("form", dlg).onsubmit = function (e) {
      e.preventDefault();
      savePost(dlg);
    };
    return dlg;
  }

  function openWrite(post) {
    var dlg = ensureDialog();
    state.editing = post || null;
    $("#lb-d-head", dlg).textContent = post ? "글 수정" : "글쓰기";
    $("#lb-d-cat", dlg).value = post ? post.category : "지원금";
    $("#lb-d-title", dlg).value = post ? post.title : "";
    $("#lb-d-summary", dlg).value = post ? post.summary : "";
    $("#lb-d-body", dlg).value = post ? post.body : "";
    $("#lb-d-link", dlg).value = post && post.link ? post.link : "";
    $("#lb-d-msg", dlg).hidden = true;
    $("#lb-d-pwchange", dlg).hidden = true;
    $("#lb-d-auth", dlg).hidden = !!getToken();
    if (!getToken()) $("#lb-d-pw", dlg).value = "";
    $("#lb-d-pw", dlg).type = "password";
    var showBtn = $("#lb-d-pwshow", dlg);
    if (showBtn) showBtn.textContent = "입력값 보기";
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
    $("#lb-d-save", dlg).disabled = true;
    note(dlg, "저장 중…", true);

    job.then(function (tok) {
      setToken(tok);
      showWriteUI();
      return rpc("living_save", {
        p_token: tok,
        p_id: state.editing ? state.editing.id : null,
        p_category: cat,
        p_title: title,
        p_summary: summary,
        p_body: body,
        p_link: link
      });
    }).then(function (id) {
      note(dlg, "저장했습니다.", true);
      setTimeout(function () {
        closeDialog(dlg);
        if (state.editing) {
          if (window.__PAGES || $("[data-lb-view]")) {
            if (window.__PAGES) location.hash = "#route=post.html?id=" + id;
            else location.reload();
          } else { go("post.html?id=" + id); }
        } else {
          go("post.html?id=" + id);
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

  /* ── 시작 ── */
  function bindWriteButtons() {
    $$("[data-lb-write]").forEach(function (b) {
      b.onclick = function (e) { e.preventDefault(); openWrite(null); };
    });
  }

  function init() {
    initAdminGate();
    bindWriteButtons();
    initBoard();
    initPost();
  }

  window.LivingBoard = { init: init, openWrite: openWrite, initPost: initPost };
  window.__initBoard = initBoard;
  window.__initPost = initPost;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
