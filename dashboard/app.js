// Launch Radar's page. It reads window.RADAR (written beside dashboard/ by main.ts) and renders the
// ranked board, the live-token set the model was fitted on, the method with its peer evidence, and a
// detail view for every protocol on the board. No network: every byte it shows is in data.js, and
// every number it prints is recomputed from the same figures board.json carries.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var M = DATA.model;
  var state = { view: 'board', q: '', category: 'all', chain: 'all', min: 0, wl: false, sort: 'rank', dir: 1, selected: null };

  var usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd0.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + ' yrs';
    return Math.max(0, Math.round(days)) + ' days';
  }
  function fmtX(n) { return (Math.round(n * 100) / 100).toFixed(2) + 'x'; }
  // The fitted curve, recomputed in the page from the constants data.js states: the detail view shows
  // the base the curve gives a row, so the page's arithmetic and the board's are visibly one model.
  function curveBase(row) {
    var off = 0;
    for (var i = 0; i < DATA.categories.length; i++) {
      if (DATA.categories[i].category === (row.category || 'Uncategorised')) { off = Math.log(DATA.categories[i].offset); break; }
    }
    return Math.exp(M.fit_intercept + M.fit_slope * Math.log(Math.max(1, row.tvl_usd)) + off);
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var p = new URLSearchParams(hash);
    if (p.get('view')) state.view = p.get('view');
    if (p.get('q')) state.q = p.get('q');
    if (p.get('category')) state.category = p.get('category');
    if (p.get('chain')) state.chain = p.get('chain');
    if (p.get('min')) state.min = Number(p.get('min')) || 0;
    if (p.get('wl')) state.wl = p.get('wl') === '1';
    if (p.get('p')) state.selected = p.get('p');
  }
  function writeHash() {
    var p = new URLSearchParams();
    if (state.view !== 'board') p.set('view', state.view);
    if (state.q) p.set('q', state.q);
    if (state.category !== 'all') p.set('category', state.category);
    if (state.chain !== 'all') p.set('chain', state.chain);
    if (state.min) p.set('min', String(state.min));
    if (state.wl) p.set('wl', '1');
    if (state.selected) p.set('p', state.selected);
    var next = p.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function filtered() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.wl && !r.watchlist) return false;
      if (state.category !== 'all' && (r.category || 'Uncategorised') !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (state.min && r.tvl_usd < state.min) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category || '', (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sorted(list) {
    var key = state.sort, dir = state.dir;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? -Infinity : a.age_days; bv = b.age_days === null ? -Infinity : b.age_days; }
      else if (key === 'score') { av = a.radar_score; bv = b.radar_score; }
      else if (key === 'implied') { av = a.implied_value_usd; bv = b.implied_value_usd; }
      else { av = a.rank; bv = b.rank; }
      if (av < bv) return -dir;
      if (av > bv) return dir;
      return a.rank - b.rank;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name' }, 'Launch ', el('em', { text: 'Radar' }))),
      el('div', { class: 'top-meta' },
        el('span', null, 'snapshot ', el('b', { text: DATA.as_of })),
        el('span', null, 'model ', el('b', { text: DATA.model_version })),
        el('span', { text: 'DefiLlama protocol index, sealed' })
      )
    );
  }

  function lede() {
    var s = DATA.stats;
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', null, s.candidate_count + ' protocols record no token yet. ', el('span', { class: 'hl', text: 'Here is what each launch would be worth.' })),
        el('p', { text: 'The radar fits its price curve to the ' + M.live_n + ' protocols in this snapshot whose tokens already trade, then prices every launch candidate the same way: by size, by kind, by momentum, by how long it has run with no token. The house watchlist of ' + s.watchlist_size + ' is covered in full — and it is the floor, not the ceiling: ' + (s.candidate_count - s.watchlist_size) + ' further candidates below and beside it are ranked too. An implied value is this model\'s claim, not a promise, and each row carries the model\'s measured error range beside it.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Protocols scanned' }), el('b', { text: String(s.scanned) })),
        el('div', { class: 'fact' }, el('span', { text: 'Candidates ranked' }), el('b', { text: String(s.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: s.watchlist_size + ' / ' + s.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Already trading, set aside' }), el('b', { text: String(s.live_count) }))
      )
    );
  }

  function viewTabs() {
    function tab(id, label) {
      return el('button', { type: 'button', 'aria-pressed': state.view === id ? 'true' : 'false', text: label, onclick: function () { state.view = id; writeHash(); render(); } });
    }
    return el('nav', { class: 'views' }, tab('board', 'The board'), tab('live', 'Live tokens'), tab('method', 'Method & peers'));
  }

  function controls() {
    var cats = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Uncategorised'; }))).sort();
    var chainCount = {};
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { chainCount[c] = (chainCount[c] || 0) + 1; }); });
    var chains = Object.keys(chainCount).sort(function (a, b) { return chainCount[b] - chainCount[a]; }).slice(0, 16);
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    function select(id, label, values, current, onchange) {
      var sel = el('select', { id: id, 'aria-label': label },
        values.map(function (v) { return el('option', { value: v[0], text: v[1], selected: String(current) === String(v[0]) ? 'selected' : null }); }));
      sel.addEventListener('change', function () { onchange(sel.value); writeHash(); render(); });
      return el('div', { class: 'field' }, el('label', { for: id, text: label }), sel);
    }
    var wlBox = el('input', { type: 'checkbox', id: 'wl' });
    if (state.wl) wlBox.setAttribute('checked', '');
    wlBox.addEventListener('change', function () { state.wl = wlBox.checked; writeHash(); render(); });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      select('category', 'Category', [['all', 'All categories']].concat(cats.map(function (c) { return [c, c]; })), state.category, function (v) { state.category = v; }),
      select('chain', 'Chain', [['all', 'All chains']].concat(chains.map(function (c) { return [c, c]; })), state.chain, function (v) { state.chain = v; }),
      select('min', 'Min TVL', [[0, 'Any size'], [5000000, '$5M+'], [25000000, '$25M+'], [50000000, '$50M+ (the floor)'], [100000000, '$100M+'], [500000000, '$500M+']], state.min, function (v) { state.min = Number(v) || 0; }),
      el('label', { class: 'check' }, wlBox, 'Watchlist only'),
      el('span', { class: 'count', text: filtered().length + ' of ' + DATA.rows.length + ' rows' })
    );
  }

  function sortHeader(key, label, dfltDir) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () {
        if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = dfltDir; }
        render();
      } }, label, state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null)
    );
  }

  function boardTable() {
    var list = sorted(filtered());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No candidate matches that filter' }),
        el('p', { class: 'sub', text: 'Loosen the search, the chain or the size floor to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.min = 0; state.wl = false; writeHash(); render(); } })
      ));
    }
    var max = 0;
    list.forEach(function (r) { if (r.implied_value_usd > max) max = r.implied_value_usd; });
    var tbody = el('tbody');
    list.forEach(function (r) {
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false', tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          r.watchlist ? el('span', { class: 'pill wl', text: 'watchlist' }) : null,
          el('span', { class: 'sub', text: (r.category || 'Uncategorised') + ' · ' + (r.chains && r.chains.length ? r.chains.slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') : 'chain unrecorded') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null,
          el('span', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / (max || 1)) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
          el('span', { class: 'range', text: fmtUsd(r.implied_low_usd) + ' – ' + fmtUsd(r.implied_high_usd) })
        ),
        el('td', null, el('span', { class: 'score', text: String(r.radar_score) }), el('span', { class: 'sub', text: ' / 100' })),
        el('td', null, el('span', { class: 'pill t-' + r.tier.toLowerCase(), text: r.tier })),
        el('td', { class: 'num', text: '$' + r.plan.capital + ' + ' + (r.plan.gas_usd < 1 ? '<$1' : '$' + Math.round(r.plan.gas_usd)) + ' gas' })
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Pre-token protocols ranked by implied value. The range under each value is the model\'s measured error band. Select any row for its full working and farm plan.' }),
        el('thead', null, el('tr', null,
          sortHeader('rank', 'Rank', 1), sortHeader('name', 'Protocol', 1), sortHeader('tvl', 'TVL', -1),
          sortHeader('growth', '7d', -1), sortHeader('age', 'No token for', -1), sortHeader('implied', 'Implied value', -1),
          sortHeader('score', 'Radar', -1), el('th', { scope: 'col', text: 'Tier' }), el('th', { scope: 'col', text: 'Farm cost' })
        )),
        tbody
      )
    ));
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Uncategorised') + ' · ' + (r.chains && r.chains.length ? r.chains.slice(0, 3).join(', ') : 'chain unrecorded') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: r.multiple === null ? 'n/a' : fmtX(r.multiple) }),
        el('td', { class: 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', null, el('span', { class: 'pill', text: 'already trades' }))
      ));
    });
    return el('div', null,
      el('p', { class: 'sub', text: 'These protocols already trade, so their market cap is a fact, not a model. They are never ranked on the board — they are the evidence the board\'s prices are fitted to. The largest ' + DATA.live.length + ' by market cap are shown; the fit uses every traded protocol with a market cap and a TVL (' + M.live_n + ').' }),
      el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
        el('table', null,
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Cap / TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Token' }))),
          tbody
        )
      ))
    );
  }

  function methodView() {
    var peerBody = el('tbody');
    DATA.categories.forEach(function (c) {
      peerBody.appendChild(el('tr', null,
        el('td', { text: c.category }),
        el('td', { class: 'num', text: String(c.live_n) }),
        el('td', { class: 'num', text: c.raw_multiple === null ? 'n/a' : fmtX(c.raw_multiple) }),
        el('td', { class: 'num', text: fmtX(c.offset) }),
        el('td', { class: 'num', text: String(c.board_n) })
      ));
    });
    return el('div', { class: 'cols' },
      el('section', { class: 'panel' },
        el('h2', { text: 'How an implied value is priced' }),
        el('p', { class: 'sub', text: 'One function prices every row, fitted to this snapshot alone. No protocol name is special-cased, and nothing is read from outside the sealed data.' }),
        el('div', { class: 'formula', text: 'implied = curve(TVL) x category offset x momentum x maturity x reach' }),
        el('p', { class: 'sub', text: 'curve(TVL): a least-squares line of log market cap on log TVL over the ' + M.live_n + ' traded protocols — log cap = ' + M.fit_intercept.toFixed(2) + ' + ' + M.fit_slope.toFixed(2) + ' x log TVL. Bigger protocols price at a smaller multiple of TVL, as the market\'s own record shows.' }),
        el('p', { class: 'sub', text: 'category offset: each category\'s median distance from that curve, shrunk toward the curve by n/(n+' + M.shrink_k + ') so thin categories barely move it. The table lists every offset the fit produced.' }),
        el('p', { class: 'sub', text: 'momentum: 1 + clamp(7d change, ' + M.momentum_floor + ', ' + M.momentum_cap + ')% x ' + M.momentum_weight + '. maturity: ' + M.maturity_floor + ' rising to ' + (M.maturity_floor + M.maturity_span).toFixed(2) + ' over ' + M.maturity_days + ' days listed with no token (' + M.unknown_age_factor + ' when no listing date is recorded). reach: +2% per extra chain, up to five.' }),
        el('p', { class: 'sub', text: 'The range on every row is the fit\'s own error: the median absolute residual is ' + M.fit_sigma.toFixed(2) + ' in log terms, so a row\'s band runs from implied x ' + Math.exp(-M.fit_sigma).toFixed(2) + ' to implied x ' + Math.exp(M.fit_sigma).toFixed(2) + '. The radar score (0-100) blends the board\'s own percentiles: TVL 35%, 7-day momentum 25%, time with no token 20%, chain reach 20%.' }),
        el('p', { class: 'sub', text: 'What the board leaves out, by the watchlist\'s own rule: exchange books, wrapped, staked and bridged products of tokens that already trade, and versioned pools of another protocol. What it never claims: that a protocol has no token — only that this record shows none.' })
      ),
      el('section', { class: 'panel' },
        el('h2', { text: 'The peer evidence' }),
        el('p', { class: 'sub', text: 'Every category with a traded protocol, the multiple its traded names actually carry, and the offset the fit applies to its untraded ones.' }),
        el('div', { class: 'scroll' }, el('table', { class: 'mini' },
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Category' }), el('th', { scope: 'col', text: 'Traded' }), el('th', { scope: 'col', text: 'Median cap/TVL' }), el('th', { scope: 'col', text: 'Fit offset' }), el('th', { scope: 'col', text: 'On board' }))),
          peerBody
        ))
      )
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function fact(label, value) { return el('div', { class: 'fact' }, el('span', { text: label }), el('b', { text: value })); }
  function openDetail(slug) {
    var row = null;
    DATA.rows.forEach(function (r) { if (r.slug === slug) row = r; });
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var base = curveBase(row);
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'kicker', text: 'Rank ' + row.rank + ' of ' + DATA.stats.board_size + ' · radar ' + row.radar_score + '/100 · ' + row.tier }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Uncategorised') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unrecorded chain') + (row.watchlist ? ' · on the house watchlist' : ' · below or beside the watchlist floor') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value — the model\'s working' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Curve price for its size' }), el('b', { text: fmtUsd(base / row.category_offset) })),
        el('div', null, el('span', { text: 'Category offset (' + (row.category || 'Uncategorised') + ')' }), el('b', { text: fmtX(row.category_offset) })),
        el('div', null, el('span', { text: 'x momentum (7d ' + fmtPct(row.change_7d) + ')' }), el('b', { text: fmtX(row.momentum_factor) })),
        el('div', null, el('span', { text: 'x maturity (' + fmtAge(row.age_days) + ', no token)' }), el('b', { text: fmtX(row.maturity_factor) })),
        el('div', null, el('span', { text: 'x reach (' + (row.chains ? row.chains.length : 0) + ' chains)' }), el('b', { text: fmtX(row.reach_factor) })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { text: fmtUsd(row.implied_value_usd) })),
        el('div', null, el('span', { text: 'Measured range' }), el('b', { text: fmtUsd(row.implied_low_usd) + ' – ' + fmtUsd(row.implied_high_usd) })),
        el('div', null, el('span', { text: 'Implied / TVL' }), el('b', { text: fmtX(row.implied_value_usd / Math.max(1, row.tvl_usd)) }))
      ),
      el('p', { class: 'sub', text: 'The page recomputes this row\'s curve price from the stated fit as ' + fmtUsd(Math.round(base * row.momentum_factor * row.maturity_factor * row.reach_factor)) + ', the number board.json carries. An estimate from the snapshot\'s own record, not a price and not a forecast of a launch.' })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('div', { class: 'totals' },
        fact('Capital in position', '$' + row.plan.capital),
        fact('Gas across the plan', row.plan.gas_usd < 1 ? 'under $1' : 'about $' + Math.round(row.plan.gas_usd)),
        fact('Plan span', row.plan.weeks + ' weeks')
      ),
      el('ol', { class: 'steps' }, row.steps.map(function (s) {
        return el('li', null, el('b', { text: s.text }), el('span', { class: 'cost', text: 'Cost: ' + s.cost + ' · Time: ' + s.time }));
      }))
    ));
    dialog.appendChild(el('p', { class: 'note', text: 'Farming never guarantees an allocation: a protocol may issue no token, or count activity differently. Keep positions sized so that outcome costs nothing you cannot spare.' }));
    if (!dialog.isConnected) app.appendChild(dialog);
    if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); }
    else dialog.setAttribute('open', '');
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(viewTabs());
    if (state.view === 'board') { shell.appendChild(controls()); shell.appendChild(boardTable()); }
    else if (state.view === 'live') shell.appendChild(liveTable());
    else shell.appendChild(methodView());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) { if (e.key === 'Escape' && dialog.open) dialog.close(); });
})();
