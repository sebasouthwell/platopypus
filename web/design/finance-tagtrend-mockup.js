// Invented data: monthly spend in pounds, Jan..Dec.
const M = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const T = {
  holiday:      [0,0,0,0,40,0,0,0,180,620,30,0],
  climbing:     [60,85,70,140,90,75,110,95,80,70,160,120],
  'work-lunch': [48,52,60,44,58,62,40,12,55,64,70,38],
  birthday:     [0,0,95,0,0,30,0,0,0,0,0,210],
  pub:          [42,38,55,60,48,70,66,58,40,35,52,90],
  club:         [0,25,30,0,45,20,60,0,35,25,0,80],
  gift:         [0,0,40,0,0,25,0,0,0,0,30,150],
  car:          [0,30,0,0,220,0,0,35,0,0,0,40],
};
const N = { holiday: 20, climbing: 34, 'work-lunch': 24, birthday: 10, pub: 33, club: 14, gift: 9, car: 6 };
const PAL = ['#338ced','#e76624','#00a888','#d28e05','#e24d8b','#0aac23','#9887ef','#eb6263'];
const sum = tags => M.map((_, i) => tags.reduce((s, t) => s + T[t][i], 0));
const tot = v => v.reduce((a, b) => a + b, 0);
function chart(host, W, H, sel, series) {
  const P = { l: 34, r: 84, t: 10, b: 22 };
  const max = Math.ceil(Math.max(...series.flatMap(s => s.v)) / 100) * 100;
  const x = i => P.l + i * (W - P.l - P.r) / 11, y = v => H - P.b - v / max * (H - P.t - P.b);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Spending by tag per month">`;
  for (let k = 0; k <= 2; k++) { const v = max * k / 2; s += `<line class="gl" x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${P.l - 6}" y="${y(v) + 3.5}" text-anchor="end">£${v}</text>`; }
  M.forEach((m, i) => { if (W < 500 ? i % 2 === 0 : true) s += `<text class="ax" x="${x(i)}" y="${H - 6}" text-anchor="middle">${m}</text>`; });
  s += `<line class="xh" x1="${x(sel)}" x2="${x(sel)}" y1="${P.t}" y2="${H - P.b}"/>`;
  const ends = [];
  for (const se of series) { s += `<path class="ln" stroke="${se.c}" d="${se.v.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')}"/><circle class="dt" cx="${x(sel)}" cy="${y(se.v[sel])}" r="4.5" fill="${se.c}"/>`; ends.push({ se, yy: y(se.v[11]) }); }
  ends.sort((a, b) => a.yy - b.yy); for (let i = 1; i < ends.length; i++) if (ends[i].yy - ends[i - 1].yy < 12) ends[i].yy = ends[i - 1].yy + 12;
  for (const e of ends) s += `<text class="lab" x="${x(11) + 8}" y="${e.yy + 4}">${e.se.name}</text>`;
  s += '</svg>';
  const tip = `<div class="z-tip" style="${sel > 5 ? `right:${(W - x(sel) + 10) / W * 100}%` : `left:${(x(sel) + 10) / W * 100}%`};top:0"><b>${M[sel]}</b><div>${series.map(se => `<i style="background:${se.c}"></i><span>${se.name}</span><em>£${se.v[sel]}</em>`).join('')}</div></div>`;
  host.innerHTML = s + tip;
}
const view = [{ name: 'Going out', v: sum(['pub', 'club']), c: PAL[0] }, { name: 'Birthdays', v: sum(['birthday', 'gift']), c: PAL[1] }, { name: '#climbing', v: T.climbing, c: PAL[2] }];
chart(document.getElementById('c1'), 358, 230, 9, view);
const all = Object.keys(T).map((t, i) => ({ name: `#${t}`, v: T[t], c: PAL[i] }));
chart(document.getElementById('c2'), 470, 270, 9, all);
document.getElementById('k2').innerHTML = all.map(se => `<label class="z-on"><input type="checkbox" checked><i style="background:${se.c}"></i><span>${se.name}</span><em>£${tot(se.v)}</em></label>`).join('') + '<p class="z-note" style="margin:6px 6px 0;color:var(--brass)">Save as a view…</p>';
document.getElementById('k3').innerHTML = '<div class="z-search">Search your tags</div>' + Object.keys(T).sort().map(t => `<div class="z-opt"><span>#${t}</span><em>${N[t]} lines</em></div>`).join('');
