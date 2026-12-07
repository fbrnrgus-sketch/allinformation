/* 맞춤 혜택 찾기 — 연령·지역·가구 상황·소득으로 제도 카드 거르기 */
(function () {
  "use strict";

  var form = document.getElementById("elig-form");
  var list = document.getElementById("elig-list");
  if (!form || !list) return;

  var els = {
    count: document.getElementById("elig-count"),
    hint: document.getElementById("elig-hint"),
    empty: document.getElementById("elig-empty"),
    reset: document.getElementById("elig-reset"),
    more: document.getElementById("elig-more")
  };

  var NEED_LABEL = {
    single: "1인 가구",
    family: "맞벌이·자녀 양육",
    biz: "소상공인·자영업",
    transit: "대중교통 자주 이용",
    low: "기초·차상위·저소득"
  };
  var INCOME_LABEL = {
    low100: "중위소득 100% 이하",
    mid150: "중위소득 150% 이하"
  };
  var IDLE_LIMIT = 8;
  var expanded = false;

  var cards = Array.prototype.slice.call(list.querySelectorAll(".benefit")).map(function (el, i) {
    return {
      el: el,
      i: i,
      title: el.getAttribute("data-title") || "",
      ages: (el.getAttribute("data-ages") || "").split(/\s+/).filter(Boolean),
      regions: (el.getAttribute("data-regions") || "").split(/\s+/).filter(Boolean),
      income: el.getAttribute("data-income") || "any",
      need: (el.getAttribute("data-need") || "").split(/\s+/).filter(Boolean),
      cat: el.getAttribute("data-cat") || ""
    };
  });

  function radio(name) {
    var el = form.querySelector('input[name="' + name + '"]:checked');
    return el ? el.value : "";
  }

  function situations() {
    return Array.prototype.slice
      .call(form.querySelectorAll('input[name="situ"]:checked'))
      .map(function (el) { return el.value; });
  }

  function ageOk(m, age) {
    if (!age) return true;
    return m.ages.indexOf(age) > -1 || m.ages.indexOf("전체") > -1;
  }

  function regionOk(m, region) {
    if (!region) return true;
    if (m.regions.indexOf("전국") > -1) return true;
    if (region === "그 외") return false;
    return m.regions.indexOf(region) > -1;
  }

  function incomeOk(m, income, sits) {
    if (!income) return true;
    var tier = income;
    if (tier === "general" && sits && sits.indexOf("low") > -1) tier = "low100";
    if (tier === "general") return m.income === "any";
    if (tier === "low100") return true;
    return m.income === "any" || m.income === "limit";
  }

  function needOk(m, sits) {
    if (!m.need.length) return true;
    for (var i = 0; i < m.need.length; i++) {
      if (sits.indexOf(m.need[i]) > -1) return true;
    }
    return false;
  }

  function state() {
    var age = radio("age");
    var region = radio("region");
    var income = radio("income");
    var sits = situations();
    return {
      age: age,
      region: region,
      income: income,
      sits: sits,
      idle: !age && !region && !income && sits.length === 0
    };
  }

  function sortShown(shown) {
    return shown.slice().sort(function (a, b) {
      var al = a.regions.indexOf("전국") > -1 ? 1 : 0;
      var bl = b.regions.indexOf("전국") > -1 ? 1 : 0;
      if (al !== bl) return al - bl;
      var ag = a.cat === "지원금" ? 0 : 1;
      var bg = b.cat === "지원금" ? 0 : 1;
      if (ag !== bg) return ag - bg;
      return a.i - b.i;
    });
  }

  function label(m, count) {
    if (count > 1) return m.title + " 외 " + (count - 1) + "개가 더 나옵니다.";
    return m.title + josa(m.title, "이", "가") + " 더 나옵니다.";
  }

  function josa(word, jong, noJong) {
    var code = word.charCodeAt(word.length - 1);
    var hasJong = code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 !== 0;
    return hasJong ? jong : noJong;
  }

  function buildHints(s) {
    var groups = {};
    cards.forEach(function (m) {
      if (m.ok) return;
      if (!ageOk(m, s.age) || !regionOk(m, s.region)) return;
      var fIncome = !incomeOk(m, s.income, s.sits);
      var fNeed = !needOk(m, s.sits);
      if (fIncome && fNeed) return;
      if (fNeed) {
        m.need.forEach(function (n) {
          if (s.sits.indexOf(n) > -1) return;
          var k = "situ:" + n;
          if (!groups[k]) groups[k] = { act: "situ", value: n, items: [] };
          groups[k].items.push(m);
        });
      } else if (fIncome) {
        var target = m.income === "low" ? "low100" : "mid150";
        var k2 = "income:" + target;
        if (!groups[k2]) groups[k2] = { act: "income", value: target, items: [] };
        groups[k2].items.push(m);
      }
    });
    return Object.keys(groups)
      .map(function (k) { return groups[k]; })
      .sort(function (a, b) { return b.items.length - a.items.length; })
      .slice(0, 2);
  }

  function renderHints(s, n) {
    if (!els.hint) return;
    var hints = buildHints(s);
    if (!hints.length) {
      els.hint.hidden = true;
      els.hint.innerHTML = "";
      return;
    }
    els.hint.innerHTML = hints
      .map(function (h) {
        if (h.act === "situ") {
          var word = NEED_LABEL[h.value];
          return '<button type="button" data-act="situ" data-value="' + h.value + '">‘' + word + "’" +
            josa(word, "을", "를") + " 함께 고르면</button> " + label(h.items[0], h.items.length);
        }
        var inc = INCOME_LABEL[h.value];
        return '<button type="button" data-act="income" data-value="' + h.value + '">‘' + inc + "’" +
          josa(inc, "으로", "로") + " 바꾸면</button> " + label(h.items[0], h.items.length);
      })
      .join("<br>");
    els.hint.hidden = false;
  }

  function render() {
    var s = state();
    var shown = [];
    cards.forEach(function (m) {
      m.ok = s.idle || (ageOk(m, s.age) && regionOk(m, s.region) && incomeOk(m, s.income, s.sits) && needOk(m, s.sits));
      m.el.hidden = !m.ok;
      if (m.ok) shown.push(m);
    });

    var visible = shown;
    var limit = s.idle && !expanded ? IDLE_LIMIT : 0;
    if (limit && shown.length > limit) {
      visible = shown.slice(0, limit);
      shown.forEach(function (m, idx) { m.el.hidden = idx >= limit; });
    }

    (s.idle ? visible : sortShown(visible)).forEach(function (m) { list.appendChild(m.el); });
    if (els.count) {
      if (s.idle) {
        els.count.textContent = "제도 " + cards.length + "개 · 조건을 고르면 더 정확해집니다";
      } else if (shown.length === 0) {
        els.count.textContent = "조건에 맞는 제도 0개";
      } else {
        els.count.textContent = "조건에 맞는 제도 " + shown.length + "개";
      }
    }
    if (els.empty) els.empty.hidden = shown.length !== 0;

    if (els.more) {
      var rest = s.idle && !expanded ? cards.length - Math.min(cards.length, IDLE_LIMIT) : 0;
      if (rest > 0) {
        els.more.hidden = false;
        els.more.textContent = "전체 " + cards.length + "개 제도 모두 보기";
      } else if (s.idle && expanded) {
        els.more.hidden = false;
        els.more.textContent = "접기";
      } else {
        els.more.hidden = true;
      }
    }

    renderHints(s, shown.length);
  }

  form.addEventListener("change", render);
  form.addEventListener("input", render);

  if (els.reset) {
    els.reset.addEventListener("click", function () {
      Array.prototype.forEach.call(form.querySelectorAll("input"), function (el) {
        el.checked = false;
      });
      expanded = false;
      render();
    });
  }

  if (els.more) {
    els.more.addEventListener("click", function () {
      expanded = !expanded;
      render();
    });
  }

  if (els.hint) {
    els.hint.addEventListener("click", function (e) {
      var btn = e.target.closest ? e.target.closest("button[data-act]") : null;
      if (!btn) return;
      var act = btn.getAttribute("data-act");
      var value = btn.getAttribute("data-value");
      var target = act === "situ"
        ? form.querySelector('input[name="situ"][value="' + value + '"]')
        : form.querySelector('input[name="income"][value="' + value + '"]');
      if (target) {
        target.checked = true;
        render();
      }
    });
  }

  render();
})();
