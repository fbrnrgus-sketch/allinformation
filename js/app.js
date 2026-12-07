/* 글 목록 필터 — 카테고리·연령·상황·지역·검색어 */
(function () {
  "use strict";

  var list = document.getElementById("post-list");
  if (!list) return;

  var els = {
    q: document.getElementById("f-q"),
    age: document.getElementById("f-age"),
    group: document.getElementById("f-group"),
    region: document.getElementById("f-region"),
    reset: document.getElementById("f-reset"),
    count: document.getElementById("f-count"),
    empty: document.getElementById("f-empty"),
    chips: Array.prototype.slice.call(document.querySelectorAll("[data-cat]"))
  };
  var items = Array.prototype.slice.call(list.querySelectorAll(".post-item"));
  var state = { cat: "전체" };

  function has(str, val) {
    return str.split(" ").indexOf(val) > -1;
  }

  function matches(el) {
    if (state.cat !== "전체" && el.getAttribute("data-cat") !== state.cat) return false;
    var ages = el.getAttribute("data-ages") || "";
    if (els.age.value !== "전체" && !has(ages, els.age.value) && !has(ages, "전체")) return false;
    var groups = el.getAttribute("data-groups") || "";
    if (els.group.value !== "전체" && !has(groups, els.group.value) && !has(groups, "공통")) return false;
    var region = el.getAttribute("data-region");
    if (els.region.value === "전국 공통" && region !== "전국") return false;
    if (els.region.value === "수도권·지자체" && region !== "지역") return false;
    var q = (els.q.value || "").trim().toLowerCase();
    if (q) {
      var hay = (el.getAttribute("data-keys") || "").toLowerCase();
      var words = q.split(/\s+/);
      for (var i = 0; i < words.length; i++) {
        if (hay.indexOf(words[i]) === -1) return false;
      }
    }
    return true;
  }

  function setCat(cat) {
    state.cat = cat;
    els.chips.forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-cat") === cat ? "true" : "false");
    });
    render();
  }

  function render() {
    var n = 0;
    items.forEach(function (el) {
      var ok = matches(el);
      el.hidden = !ok;
      if (ok) n += 1;
    });
    if (els.count) els.count.textContent = "글 " + n + "편";
    if (els.empty) els.empty.hidden = n !== 0;
  }

  function reset() {
    els.q.value = "";
    els.age.value = "전체";
    els.group.value = "전체";
    els.region.value = "전체";
    setCat("전체");
  }

  [els.q, els.age, els.group, els.region].forEach(function (el) {
    el.addEventListener("input", render);
    el.addEventListener("change", render);
  });
  els.reset.addEventListener("click", reset);
  els.chips.forEach(function (b) {
    b.addEventListener("click", function () { setCat(b.getAttribute("data-cat")); });
  });

  var params = new URLSearchParams(window.location.search);
  var cat = params.get("cat");
  setCat(cat === "지원금" || cat === "할인" ? cat : "전체");
})();
