/* K-패스(모두의카드) 환급 계산기 — 2026년 기준 */
(function () {
  "use strict";

  var RATE = { "일반": 0.2, "청년": 0.3, "어르신": 0.3, "2자녀": 0.3, "3자녀 이상": 0.5, "저소득": 0.533 };
  var TIER = { "일반": "일반", "청년": "청년", "어르신": "청년", "2자녀": "청년", "3자녀 이상": "3자녀", "저소득": "3자녀" };
  var BASE = {
    "수도권": { "일반": [62000, 100000], "청년": [55000, 90000], "3자녀": [45000, 80000] },
    "일반 지방권": { "일반": [55000, 95000], "청년": [50000, 85000], "3자녀": [40000, 75000] },
    "우대지원지역": { "일반": [50000, 90000], "청년": [45000, 80000], "3자녀": [35000, 70000] },
    "특별지원지역": { "일반": [45000, 85000], "청년": [40000, 75000], "3자녀": [30000, 65000] }
  };

  var c = {
    cost: document.getElementById("c-cost"),
    range: document.getElementById("c-range"),
    trips: document.getElementById("c-trips"),
    type: document.getElementById("c-type"),
    region: document.getElementById("c-region"),
    peak: document.getElementById("c-peak"),
    out: document.getElementById("c-out")
  };
  if (!c.out) return;

  function won(n) { return Math.round(n).toLocaleString("ko-KR"); }

  function calc() {
    var cost = Math.max(0, Number(c.cost.value) || 0);
    var trips = Math.max(0, Number(c.trips.value) || 0);
    var type = c.type.value;
    var region = c.region.value;
    var rate = RATE[type] + (c.peak.checked ? 0.3 : 0);
    if (rate > 0.833) rate = 0.833;
    var base = BASE[region][TIER[type]];

    if (trips < 15) {
      c.out.innerHTML = '<p class="big">환급 0원</p>' +
        '<p class="sub">환급은 매월 1일부터 말일까지 <b>15회 이상</b> 이용해야 나옵니다(가입 첫 달은 예외). ' +
        "횟수는 승차가 아니라 환승을 묶은 ‘통행’ 기준으로 셉니다.</p>" +
        '<p class="sub" style="margin-top:10px">이번 달 ' + trips + "회라면 15회까지 " + (15 - trips) + "회 더 이용해 보세요.</p>";
      return;
    }

    var rows = [
      { name: "기본형(정률 " + (Math.round(rate * 1000) / 10) + "%)", v: cost * rate },
      { name: "정액 일반형(기준 " + won(base[0]) + "원)", v: Math.max(0, cost - base[0]) },
      { name: "정액 플러스형(기준 " + won(base[1]) + "원)", v: Math.max(0, cost - base[1]) }
    ];
    var best = rows[0];
    rows.forEach(function (r) { if (r.v > best.v) best = r; });

    var table = rows.map(function (r) {
      var cls = r === best ? ' class="best"' : "";
      return "<tr" + cls + "><th>" + r.name + "</th><td>" + won(r.v) + "원</td></tr>";
    }).join("");

    c.out.innerHTML =
      '<p class="sub">이번 달 예상 환급액</p>' +
      '<p class="big">' + won(best.v) + "원</p>" +
      '<p class="sub">적용 방식: <b>' + best.name.split("(")[0] + "</b> · 실제 부담 " +
      won(Math.max(0, cost - best.v)) + "원 / 월 교통비 " + won(cost) + "원" +
      (c.peak.checked ? " · 시차 인센티브 반영" : "") + "</p>" +
      '<table><tbody>' + table + "</tbody></table>" +
      '<p class="sub" style="margin-top:12px">연간으로는 약 <b>' + won(best.v * 12) + "원</b>을 돌려받는 셈입니다. " +
      "시차출퇴근 인센티브(+30%p)는 2026년 12월 31일 이용분까지 적용됩니다.</p>";
  }

  c.range.addEventListener("input", function () {
    c.cost.value = c.range.value;
    calc();
  });
  c.cost.addEventListener("input", function () {
    c.range.value = Math.min(300000, Math.max(0, Number(c.cost.value) || 0));
    calc();
  });
  [c.trips, c.type, c.region, c.peak].forEach(function (el) {
    el.addEventListener("input", calc);
    el.addEventListener("change", calc);
  });
  calc();
})();
