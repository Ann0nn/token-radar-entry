// Token Radar v2 dashboard. Renders window.RADAR from the local data.js
// written beside this page. No network: page, data and styles are local.
//
// THE MODEL, AS THE PAGE SHOWS IT
//   expected value = launch value x token odds
//   launch value   a Huber size curve fitted on token-recording peers, so
//                  a few giant protocols cannot bend the whole curve.
//   token odds     the share of similar peers that already record a token.
//                  A peer base rate, not a prediction for any one protocol.
// The cover accounts for every protocol in the snapshot (ranked, already
// recording a token, or set aside) and shows held-out model evidence
// before the board, so the ranking never asks to be taken on faith.
//
// Older snapshots without lanes or model evidence still render: missing
// fields show as a dash and the old base-multiple formula is used instead.

(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  var RADAR = window.RADAR;
  if (!RADAR || !Array.isArray(RADAR.rows)) {
    $('rows').innerHTML = '<tr><td class="empty" colspan="8">No radar data loaded. ' +
      'Run the build so data.js sits beside this dashboard, then reload.</td></tr>';
    $('count').textContent = '';
    return;
  }

  var rows = RADAR.rows;
  var live = Array.isArray(RADAR.live) ? RADAR.live : [];
  var model = (RADAR.model && typeof RADAR.model === 'object') ? RADAR.model : {};
  var lanes = (RADAR.lanes && typeof RADAR.lanes === 'object') ? RADAR.lanes : null;
  var state = {
    query: '', category: 'all', chain: 'all', verdict: 'all',
    watchlistOnly: false, sort: 'rank', selected: null
  };
  var VERDICTS = ['FARM', 'MARGINAL', 'WAIT'];

  /* ---- small helpers ---- */

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function firstNum() {
    for (var i = 0; i < arguments.length; i++) {
      if (isNum(arguments[i])) return arguments[i];
    }
    return null;
  }
  function esc(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function intText(v) { return isNum(v) ? Math.round(v).toLocaleString('en-US') : '—'; }

  /** $2.75B, $265.4M, $5.0M, $812K. Compact dollars, dash when unknown. */
  function money(v) {
    if (!isNum(v)) return '—';
    var sign = v < 0 ? '-' : '';
    var a = Math.abs(v);
    if (a >= 1e9) return sign + '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return sign + '$' + (a / 1e3).toFixed(1) + 'K';
    return sign + '$' + Math.round(a);
  }
  function fullMoney(v) {
    return isNum(v) ? '$' + Math.round(v).toLocaleString('en-US') : '—';
  }
  /** Odds arrive as a 0 to 1 share; tolerate a 0 to 100 percent too. */
  function oddsShare(v) {
    if (!isNum(v)) return null;
    return v > 1 ? v / 100 : v;
  }
  function oddsText(v) {
    var s = oddsShare(v);
    return s === null ? '—' : Math.round(s * 100) + '%';
  }
  function fixed(v, places) { return isNum(v) ? v.toFixed(places) : '—'; }
  function ageText(days) {
    if (!isNum(days)) return '—';
    if (days < 30) return Math.round(days) + ' days';
    if (days < 365) return Math.round(days / 30.4) + ' months';
    return (days / 365).toFixed(1) + ' years';
  }
  function changeCell(pct) {
    if (!isNum(pct)) return '<span class="flat">—</span>';
    var cls = pct > 0.05 ? 'up' : pct < -0.05 ? 'down' : 'flat';
    return '<span class="' + cls + '">' + (pct > 0 ? '+' : '') + pct.toFixed(1) + '%</span>';
  }
  function chainsOf(row) { return Array.isArray(row.chains) ? row.chains : []; }
  function verdictOf(row) {
    return (typeof row.verdict === 'string' && row.verdict) ? row.verdict.toUpperCase() : null;
  }
  function chip(verdict) {
    if (!verdict) return '<span class="chip chip-none">—</span>';
    var cls = verdict === 'FARM' ? 'chip-farm'
      : verdict === 'MARGINAL' ? 'chip-marginal'
      : verdict === 'WAIT' ? 'chip-wait' : 'chip-none';
    return '<span class="chip ' + cls + '">' + esc(verdict) + '</span>';
  }

  /* ---- masthead snapshot line ---- */

  (function snapshotLine() {
    var bits = [];
    if (RADAR.as_of) bits.push('Snapshot <b>' + esc(RADAR.as_of) + '</b>');
    if (RADAR.source) bits.push(esc(RADAR.source));
    if (isNum(RADAR.floor_usd)) bits.push('Board floor <b>' + money(RADAR.floor_usd) + ' TVL</b>');
    $('snapshot').innerHTML = bits.join('<br>');
    if (RADAR.as_of || RADAR.source) {
      $('footer-note').innerHTML =
        'Snapshot' + (RADAR.as_of ? ' ' + esc(RADAR.as_of) : '') +
        (RADAR.source ? ', source: ' + esc(RADAR.source) : '') +
        '. A protocol is called pre-token when the snapshot records no token for it. ' +
        'That record is not proof it has none. Expected values are estimates from one ' +
        'snapshot and peer base rates, not promises. Farm steps are educational, not ' +
        'financial advice. Never deposit more than you can afford to lose.';
    }
  })();

  /* ---- accounting strip: ranked + token-recorded + set aside ---- */

  (function accounting() {
    var ranked = firstNum(lanes && lanes.ranked, RADAR.board_size, rows.length);
    var recorded = firstNum(lanes && lanes.token_recorded, live.length);
    var setAside = lanes ? firstNum(lanes.set_aside) : null;
    var total = firstNum(lanes && lanes.total,
      ranked + recorded + (setAside || 0));
    var preSetAside = lanes ? firstNum(lanes.pre_token_set_aside) : null;

    function part(value, label, cls) {
      return '<div class="eq-part ' + (cls || '') + '"><b>' + intText(value) +
        '</b><span>' + label + '</span></div>';
    }
    $('equation').innerHTML =
      part(total, 'accounted for', 'total') +
      '<div class="eq-op">=</div>' +
      part(ranked, 'ranked on the board') +
      '<div class="eq-op">+</div>' +
      part(recorded, 'already record a token') +
      '<div class="eq-op">+</div>' +
      part(setAside, 'set aside');

    function seg(value, cls) {
      if (!isNum(value) || !total) return '';
      return '<div class="lane-seg ' + cls + '" style="width:' +
        Math.max(0, value / total * 100).toFixed(2) + '%"></div>';
    }
    $('lane-bar').innerHTML =
      seg(ranked, 'ranked') + seg(recorded, 'recorded') + seg(setAside, 'aside');

    var notes = [];
    if (preSetAside !== null) {
      notes.push(intText(preSetAside) + ' pre-token protocols were set aside rather than ranked');
    }
    if (setAside === null) {
      notes.push('This snapshot does not record a set-aside lane, so the total covers the board and token-recording peers only');
    } else {
      notes.push('set-aside protocols are counted here, not quietly dropped');
    }
    $('account-note').textContent = notes.join(', ') + '.';

    var watchlist = firstNum(RADAR.watchlist_size,
      rows.filter(function (r) { return r.on_watchlist; }).length);
    function mini(value, label) {
      return '<div class="mini-stat"><b>' + esc(value) + '</b><span>' + label + '</span></div>';
    }
    $('account-side').innerHTML =
      mini(money(RADAR.total_implied_usd), 'total expected value') +
      mini(intText(ranked), 'protocols ranked') +
      mini(intText(watchlist), 'on the watchlist') +
      mini(isNum(RADAR.floor_usd) ? money(RADAR.floor_usd) : '—', 'board TVL floor');
  })();

  /* ---- model evidence panel ---- */

  (function evidence() {
    var hasNewModel = isNum(model.huber_slope) || isNum(model.value_heldout_miss_x) ||
      isNum(model.odds_auc) || typeof model.formula === 'string';

    function metric(value, label, note) {
      return '<div class="metric"><b>' + esc(value) + '</b><span>' + label +
        '</span><small>' + note + '</small></div>';
    }

    if (hasNewModel) {
      $('formula').textContent = (typeof model.formula === 'string' && model.formula)
        ? model.formula
        : 'Expected value = launch value (Huber size curve) × peer token odds';

      var note = 'Launch value comes from a <strong>Huber size curve</strong> fitted on ' +
        '<strong>' + intText(model.value_peers) + ' token-recording peers</strong>';
      if (isNum(model.huber_intercept) || isNum(model.huber_slope)) {
        note += ' (intercept ' + fixed(model.huber_intercept, 3) +
          ', slope ' + fixed(model.huber_slope, 3) + ')';
      }
      note += ', a fit that stops a few giants bending the curve for everyone else. ' +
        'Token odds come from <strong>' + intText(model.odds_peers) + ' peers</strong>. ' +
        'Both are checked on protocols held out of the fit.';
      $('model-note').innerHTML = note;

      var heldOut = firstNum(model.value_heldout_miss_x, model.value_median_miss_x);
      var fitNote = 'typical launch-value miss on held-out peers, as a multiple';
      if (isNum(model.value_heldout_miss_x) && isNum(model.value_median_miss_x)) {
        fitNote += '; ' + fixed(model.value_median_miss_x, 2) + '× on the fit itself';
      }
      var brierNote = 'lower is better; guessing the base rate scores ' +
        fixed(model.odds_base_brier, 3);
      if (isNum(model.odds_brier) && isNum(model.odds_base_brier) && model.odds_base_brier > 0) {
        var gain = Math.round((1 - model.odds_brier / model.odds_base_brier) * 100);
        if (gain > 0) brierNote += ', so the odds beat it by ' + gain + '%';
      }
      $('metrics').innerHTML =
        metric(isNum(heldOut) ? fixed(heldOut, 2) + '×' : '—',
          'Held-out median miss', fitNote) +
        metric(fixed(model.odds_auc, 3), 'Token odds AUC',
          'held-out separation; 0.500 is a coin flip, 1.000 is perfect') +
        metric(fixed(model.odds_brier, 3), 'Brier score', brierNote) +
        metric(intText(model.value_peers) + ' / ' + intText(model.odds_peers),
          'Peers: value / odds', 'token-recording peers behind each half of the model');
      return;
    }

    // Older snapshot fallback: the v1 base-multiple model, shown as itself.
    if (isNum(RADAR.base_multiple)) {
      $('formula').textContent = 'Implied value = TVL × ' +
        RADAR.base_multiple.toFixed(3) + ' × growth × maturity';
      $('model-note').innerHTML = 'The <strong>' + RADAR.base_multiple.toFixed(3) +
        '</strong> is the median market-cap-to-TVL ratio of <strong>' +
        intText(RADAR.base_measured_over) + ' token-trading peers</strong> in this ' +
        'snapshot, measured from the data rather than guessed. Growth adjusts for the ' +
        'last 7 days of TVL change, maturity for time tracked with no token.';
      $('metrics').innerHTML =
        metric(RADAR.base_multiple.toFixed(3) + '×', 'Base multiple',
          'median mcap / TVL of token-trading peers') +
        metric(intText(RADAR.base_measured_over), 'Peers measured',
          'token-trading protocols behind the multiple') +
        metric(intText(rows.length), 'Protocols ranked', 'pre-token board in this snapshot') +
        metric(money(RADAR.total_implied_usd), 'Total implied value',
          'sum across the whole board');
      return;
    }

    $('model-note').textContent =
      'This snapshot carries no model evidence, so treat the ranking as unproven.';
    $('metrics').innerHTML = '';
  })();

  /* ---- verdict counts, clickable as a filter ---- */

  function renderVerdicts() {
    var counts = {};
    rows.forEach(function (r) {
      var v = verdictOf(r);
      if (v) counts[v] = (counts[v] || 0) + 1;
    });
    var present = VERDICTS.filter(function (v) { return counts[v]; });
    Object.keys(counts).forEach(function (v) {
      if (present.indexOf(v) === -1) present.push(v);
    });
    if (!present.length) {
      $('verdict-list').innerHTML =
        '<p class="verdict-note">This snapshot records no verdicts. ' +
        'Use expected value and token odds to sort the board instead.</p>';
      return;
    }
    var blurbs = {
      FARM: 'worth positioning for now',
      MARGINAL: 'close call, read the detail first',
      WAIT: 'odds or value too thin today'
    };
    $('verdict-list').innerHTML = present.map(function (v) {
      var pct = rows.length ? counts[v] / rows.length * 100 : 0;
      var fill = v === 'FARM' ? 'fill-farm' : v === 'MARGINAL' ? 'fill-marginal' : 'fill-wait';
      return '<button type="button" class="verdict-row' +
        (state.verdict === v ? ' active' : '') + '" data-verdict="' + esc(v) + '">' +
        '<span class="verdict-count">' + counts[v] + '</span>' +
        '<span class="verdict-meta">' + chip(v) +
        '<small>' + esc(blurbs[v] || '') + ' · ' + Math.round(pct) + '% of the board</small>' +
        '<span class="verdict-track"><span class="verdict-fill ' + fill +
        '" style="display:block;width:' + pct.toFixed(1) + '%"></span></span>' +
        '</span></button>';
    }).join('');
    Array.prototype.forEach.call(
      $('verdict-list').querySelectorAll('.verdict-row'), function (btn) {
        btn.addEventListener('click', function () {
          var v = btn.getAttribute('data-verdict');
          state.verdict = state.verdict === v ? 'all' : v;
          $('verdict').value = state.verdict;
          renderVerdicts();
          renderBoard();
        });
      });
  }

  /* ---- filter controls ---- */

  var categories = [];
  var chainNames = [];
  var verdictNames = [];
  rows.forEach(function (row) {
    if (row.category && categories.indexOf(row.category) === -1) categories.push(row.category);
    chainsOf(row).forEach(function (c) {
      if (chainNames.indexOf(c) === -1) chainNames.push(c);
    });
    var v = verdictOf(row);
    if (v && verdictNames.indexOf(v) === -1) verdictNames.push(v);
  });
  categories.sort();
  chainNames.sort();
  verdictNames.sort(function (a, b) {
    var ia = VERDICTS.indexOf(a), ib = VERDICTS.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  function fillSelect(id, allLabel, values) {
    $(id).innerHTML = '<option value="all">' + allLabel + '</option>' +
      values.map(function (v) {
        return '<option value="' + esc(v) + '">' + esc(v) + '</option>';
      }).join('');
  }
  fillSelect('category', 'All categories', categories);
  fillSelect('chain', 'All chains', chainNames);
  fillSelect('verdict', 'All verdicts', verdictNames);

  $('search').addEventListener('input', function (e) {
    state.query = e.target.value.trim().toLowerCase();
    renderBoard();
  });
  $('category').addEventListener('change', function (e) {
    state.category = e.target.value; renderBoard();
  });
  $('chain').addEventListener('change', function (e) {
    state.chain = e.target.value; renderBoard();
  });
  $('verdict').addEventListener('change', function (e) {
    state.verdict = e.target.value;
    renderVerdicts();
    renderBoard();
  });
  $('watchlist-only').addEventListener('change', function (e) {
    state.watchlistOnly = e.target.checked; renderBoard();
  });
  $('sort').addEventListener('change', function (e) {
    state.sort = e.target.value; renderBoard();
  });

  /* ---- the board ---- */

  function filteredRows() {
    var out = rows.filter(function (row) {
      if (state.watchlistOnly && !row.on_watchlist) return false;
      if (state.category !== 'all' && row.category !== state.category) return false;
      if (state.chain !== 'all' && chainsOf(row).indexOf(state.chain) === -1) return false;
      if (state.verdict !== 'all' && verdictOf(row) !== state.verdict) return false;
      if (state.query) {
        var hay = ((row.name || '') + ' ' + (row.slug || '') + ' ' +
          (row.category || '')).toLowerCase();
        if (hay.indexOf(state.query) === -1) return false;
      }
      return true;
    });
    function key(row) {
      var v = state.sort === 'tvl' ? row.tvl_usd
        : state.sort === 'odds' ? oddsShare(row.token_odds)
        : row.implied_value_usd;
      return isNum(v) ? v : -Infinity;
    }
    if (state.sort === 'rank') {
      out.sort(function (a, b) {
        var ra = isNum(a.rank) ? a.rank : Infinity;
        var rb = isNum(b.rank) ? b.rank : Infinity;
        return ra - rb;
      });
    } else {
      out.sort(function (a, b) { return key(b) - key(a); });
    }
    return out;
  }

  function rowHtml(row) {
    var chains = chainsOf(row);
    var chainText = chains.slice(0, 2).join(', ') +
      (chains.length > 2 ? ' +' + (chains.length - 2) : '');
    var odds = oddsShare(row.token_odds);
    var oddsCell = odds === null
      ? '<span class="dash">—</span>'
      : '<b>' + oddsText(row.token_odds) + '</b>' +
        '<span class="odds-bar"><span class="odds-fill" style="display:block;width:' +
        Math.min(100, Math.max(0, odds * 100)).toFixed(1) + '%"></span></span>';
    return '<tr data-slug="' + esc(row.slug) + '" tabindex="0"' +
      (state.selected === row.slug ? ' class="selected"' : '') + '>' +
      '<td class="num rank">' + intText(row.rank) + '</td>' +
      '<td><span class="name">' + esc(row.name || row.slug) + '</span>' +
      (row.on_watchlist ? '<span class="watch-badge">Watchlist</span>' : '') +
      '<span class="sub">' + esc(row.category || 'Uncategorised') +
      (chainText ? ' · ' + esc(chainText) : '') + '</span></td>' +
      '<td class="num money">' + money(row.tvl_usd) + '</td>' +
      '<td class="num">' + changeCell(row.change_7d) + '</td>' +
      '<td class="num money">' + money(row.launch_value_usd) + '</td>' +
      '<td class="num odds-cell">' + oddsCell + '</td>' +
      '<td class="num expected">' + money(row.implied_value_usd) + '</td>' +
      '<td>' + chip(verdictOf(row)) + '</td></tr>';
  }

  function renderBoard() {
    var list = filteredRows();
    $('rows').innerHTML = list.length
      ? list.map(rowHtml).join('')
      : '<tr><td class="empty" colspan="8">No protocols match these filters. ' +
        'Loosen one and the board comes back.</td></tr>';
    $('count').textContent = list.length === rows.length
      ? rows.length + ' protocols ranked. Click a row for the value breakdown and farm steps.'
      : list.length + ' of ' + rows.length + ' protocols match.';
    Array.prototype.forEach.call($('rows').querySelectorAll('tr[data-slug]'), function (tr) {
      tr.addEventListener('click', function () { select(tr.getAttribute('data-slug')); });
      tr.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          select(tr.getAttribute('data-slug'));
        }
      });
    });
  }

  /* ---- detail view ---- */

  function labelize(key) {
    var text = String(key).replace(/_/g, ' ').replace(/\busd\b/i, 'USD');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  function factValue(key, value) {
    if (isNum(value)) {
      if (/odds|prob|share/i.test(key)) return oddsText(value);
      if (/usd|value|tvl|mcap/i.test(key) && Math.abs(value) >= 100) return money(value);
      return String(Math.round(value * 1000) / 1000);
    }
    if (typeof value === 'boolean') return value ? 'yes' : 'no';
    return String(value);
  }

  function select(slug) {
    var row = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].slug === slug) { row = rows[i]; break; }
    }
    if (!row) return;
    state.selected = slug;
    renderBoard();

    var range = Array.isArray(row.value_range) ? row.value_range : null;
    var rangeText = (range && isNum(range[0]) && isNum(range[1]))
      ? money(range[0]) + ' to ' + money(range[1]) : '—';
    var steps = Array.isArray(row.farm_steps) ? row.farm_steps : [];
    var chains = chainsOf(row);

    function dstat(value, label, cls) {
      return '<div class="detail-stat ' + (cls || '') + '"><b' +
        (label === 'Value range' ? ' class="range"' : '') + '>' + esc(value) +
        '</b><span>' + label + '</span></div>';
    }

    var breakdown;
    if (isNum(row.launch_value_usd) && oddsShare(row.token_odds) !== null) {
      breakdown = '<code>' + money(row.launch_value_usd) + ' launch value × ' +
        oddsText(row.token_odds) + ' peer token odds = ' +
        fullMoney(row.implied_value_usd) + ' expected value</code>' +
        (rangeText !== '—'
          ? '<br>Range ' + esc(rangeText) + ' reflects how far the launch-value ' +
            'curve typically misses, not a price target.'
          : '');
    } else if (row.model && isNum(row.model.base_multiple)) {
      breakdown = '<code>' + money(row.tvl_usd) + ' TVL × ' +
        row.model.base_multiple.toFixed(3) + ' base × ' +
        fixed(row.model.growth_multiplier, 3) + ' growth × ' +
        fixed(row.model.maturity_multiplier, 3) + ' maturity = ' +
        fullMoney(row.implied_value_usd) + '</code>';
    } else {
      breakdown = 'Expected value recorded as <code>' +
        fullMoney(row.implied_value_usd) + '</code>. This snapshot does not ' +
        'carry the launch value and odds behind it.';
    }

    var facts = '';
    if (row.model && typeof row.model === 'object') {
      var entries = Object.keys(row.model).filter(function (k) {
        var v = row.model[k];
        return isNum(v) || typeof v === 'string' || typeof v === 'boolean';
      });
      if (entries.length) {
        facts = '<h3>Model inputs for this row</h3><dl class="model-facts">' +
          entries.map(function (k) {
            return '<dt>' + esc(labelize(k)) + '</dt><dd>' +
              esc(factValue(k, row.model[k])) + '</dd>';
          }).join('') + '</dl>';
      }
    }

    var meta = ['Rank #' + intText(row.rank), row.category || 'Uncategorised',
      'tracked ' + ageText(row.age_days)];
    if (row.listed_at) meta.push('listed ' + row.listed_at);
    meta.push('records no token in this snapshot');

    var panel = $('detail');
    panel.classList.remove('hidden');
    panel.innerHTML =
      '<div class="detail-card">' +
      '<div class="detail-top"><div>' +
      '<h2>' + esc(row.name || row.slug) +
      (row.on_watchlist ? '<span class="watch-badge">Watchlist</span>' : '') +
      ' ' + chip(verdictOf(row)) + '</h2>' +
      '<p class="detail-meta">' + esc(meta.join(' · ')) + '</p>' +
      '</div>' +
      '<button class="close-detail" id="close-detail" type="button">Close ×</button></div>' +
      '<div class="detail-grid">' +
      dstat(money(row.launch_value_usd), 'Launch value') +
      dstat(oddsText(row.token_odds), 'Peer token odds') +
      dstat(money(row.implied_value_usd), 'Expected value', 'hero') +
      dstat(rangeText, 'Value range') +
      '</div>' +
      '<div class="breakdown">' + breakdown + '</div>' +
      '<div class="detail-cols"><div>' +
      '<h3>Farm steps, if a token ever comes</h3>' +
      (steps.length
        ? '<ol>' + steps.map(function (s) {
            return '<li>' + esc(s) + '</li>';
          }).join('') + '</ol>'
        : '<p class="no-steps">No farm steps recorded for this protocol in this snapshot.</p>') +
      '</div><div>' +
      '<h3>Chains</h3>' +
      (chains.length
        ? '<div class="chain-chips">' + chains.map(function (c) {
            return '<span class="chain-chip">' + esc(c) + '</span>';
          }).join('') + '</div>'
        : '<p class="no-steps">No chains recorded.</p>') +
      '<h3>At a glance</h3><dl class="model-facts">' +
      '<dt>TVL</dt><dd>' + money(row.tvl_usd) + '</dd>' +
      '<dt>TVL, last 7 days</dt><dd>' +
      (isNum(row.change_7d)
        ? (row.change_7d > 0 ? '+' : '') + row.change_7d.toFixed(1) + '%' : '—') +
      '</dd>' +
      '<dt>Age tracked</dt><dd>' + ageText(row.age_days) +
      (isNum(row.age_days) ? ' (' + intText(row.age_days) + ' days)' : '') + '</dd>' +
      '</dl>' + facts +
      '</div></div></div>';

    $('close-detail').addEventListener('click', closeDetail);
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function closeDetail() {
    state.selected = null;
    var panel = $('detail');
    panel.classList.add('hidden');
    panel.innerHTML = '';
    renderBoard();
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.selected) closeDetail();
  });

  /* ---- peer yardstick ---- */

  (function renderLive() {
    if (!live.length) {
      $('live').style.display = 'none';
      return;
    }
    $('live-sub').textContent = live.length + ' peers in this snapshot';
    $('live-rows').innerHTML = live.map(function (peer) {
      var multiple = firstNum(peer.multiple,
        (isNum(peer.mcap_usd) && isNum(peer.tvl_usd) && peer.tvl_usd > 0)
          ? peer.mcap_usd / peer.tvl_usd : null);
      return '<tr><td><span class="name">' + esc(peer.name || peer.slug) + '</span>' +
        '<span class="sub">' + esc(peer.category || 'Uncategorised') + '</span></td>' +
        '<td class="num money">' + money(peer.tvl_usd) + '</td>' +
        '<td class="num money">' + money(peer.mcap_usd) + '</td>' +
        '<td class="num">' + (isNum(multiple) ? multiple.toFixed(3) + '×' : '—') +
        '</td></tr>';
    }).join('');
  })();

  /* ---- deep links: #detail=, #category=, #chain=, #verdict=, #watchlist=1 ---- */

  (function applyHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    hash.split('&').forEach(function (part) {
      var kv = part.split('=');
      var key = decodeURIComponent(kv[0] || '');
      var value = decodeURIComponent(kv.slice(1).join('=') || '');
      if (key === 'category' && categories.indexOf(value) !== -1) {
        state.category = value; $('category').value = value;
      } else if (key === 'chain' && chainNames.indexOf(value) !== -1) {
        state.chain = value; $('chain').value = value;
      } else if (key === 'verdict' && verdictNames.indexOf(value.toUpperCase()) !== -1) {
        state.verdict = value.toUpperCase(); $('verdict').value = state.verdict;
      } else if (key === 'watchlist' && value === '1') {
        state.watchlistOnly = true; $('watchlist-only').checked = true;
      } else if (key === 'detail' && value) {
        state.selected = value;
      }
    });
  })();

  renderVerdicts();
  renderBoard();
  if (state.selected) select(state.selected);
})();
