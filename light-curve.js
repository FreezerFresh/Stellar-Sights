/* Stellar Sights - light curve charts.
 *
 * Reads data/light-curves.csv and draws an SVG chart for the selected planet.
 * All colors, glow, spacing and animation come from UI/light-curve-galaxy.css.
 *
 * Home page: shows the chart in #light-curve-panel when a search result is clicked.
 * Map page:  shows the chart inside #planet-info when a planet marker is clicked.
 *
 * Load this AFTER fr06.js (it reuses FR06.parseCSV).
 */
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var DATA_URL = 'data/light-curves.csv';

  // Chart size in SVG units. The SVG scales to fit its container.
  var W = 640;
  var H = 340;
  var PAD = { top: 20, right: 66, bottom: 74, left: 68 };

  // How each "notes" value in the CSV should be drawn.
  //   baseline: draw a dashed line at 1.0 and highlight the lowest point (a transit dip)
  //   inverted: smaller numbers are brighter, so the y-axis is flipped
  var UNITS = {
    relative_flux:          { label: 'Relative flux',          hint: '1.0 = normal brightness', baseline: true },
    normalized_flux:        { label: 'Normalized flux',        hint: 'baseline \u2248 1.0',     baseline: true },
    magnitude:              { label: 'Magnitude',              hint: 'higher = dimmer',         inverted: true },
    differential_magnitude: { label: 'Differential magnitude', hint: 'higher = dimmer',         inverted: true }
  };

  // ---------- small DOM helpers ----------

  function svgEl(tag, attrs, className, text) {
    var node = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach(function (name) {
      node.setAttribute(name, attrs[name]);
    });
    if (className) node.setAttribute('class', className);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function htmlEl(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function normalizeName(name) {
    return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  // ---------- loading the CSV ----------

  var loading = null;

  function loadCurves() {
    if (loading) return loading;

    loading = fetch(DATA_URL)
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.text();
      })
      .then(function (text) {
        return groupByPlanet(FR06.parseCSV(text));
      })
      .catch(function (error) {
        loading = null; // allow a retry on the next click
        throw error;
      });

    return loading;
  }

  // Planets with no data have blank time/value cells, so they end up with 0 points.
  function groupByPlanet(rows) {
    var curves = {};

    rows.forEach(function (row) {
      var key = normalizeName(row.planetname);
      if (!key) return;

      var curve = curves[key];
      if (!curve) {
        curve = curves[key] = { name: row.planetname, unit: '', source: '', points: [] };
      }

      var t = parseFloat(row.time);
      var v = parseFloat(row.value);
      if (isFinite(t) && isFinite(v)) {
        curve.points.push({ t: t, v: v });
        curve.unit = row.notes;
        curve.source = row.source;
      }
    });

    Object.keys(curves).forEach(function (key) {
      curves[key].points.sort(function (a, b) { return a.t - b.t; });
    });

    return curves;
  }

  // ---------- drawing ----------

  // Enough decimals that neighbouring axis labels stay distinct.
  function decimalsFor(range) {
    return Math.max(1, Math.min(5, Math.ceil(-Math.log10(range / 4)) + 1));
  }

  // Hours for short stretches of time, days for long ones.
  function formatDuration(days) {
    if (days < 1) return (days * 24).toFixed(1) + ' h';
    return days.toFixed(days < 10 ? 1 : 0) + ' d';
  }

  function drawChart(curve) {
    var info = UNITS[curve.unit] || { label: 'Value', hint: '' };
    var pts = curve.points;
    var tMin = pts[0].t;

    // --- Y domain ---
    var values = pts.map(function (p) { return p.v; });
    var lo = Math.min.apply(null, values);
    var hi = Math.max.apply(null, values);
    if (info.baseline) {
      lo = Math.min(lo, 1);
      hi = Math.max(hi, 1);
    }
    var pad = (hi - lo) * 0.12 || 0.01;
    lo -= pad;
    hi += pad;

    var plotW = W - PAD.left - PAD.right;
    var plotH = H - PAD.top - PAD.bottom;
    var plotBottom = PAD.top + plotH;

    function sy(v) {
      var f = (v - lo) / (hi - lo);
      return PAD.top + (info.inverted ? f : 1 - f) * plotH;
    }

    // --- X layout ---
    // The samples are sparse: a few close together, then maybe weeks later.
    // A true time axis would squash each cluster into one vertical line, so
    // clusters ("observing windows") get their own block, with a break between.
    var gaps = [];
    for (var g = 1; g < pts.length; g++) gaps.push(pts[g].t - pts[g - 1].t);
    var positive = gaps.filter(function (gap) { return gap > 0; });
    var minGap = positive.length ? Math.min.apply(null, positive) : 0;

    function isBigGap(gap) { return minGap > 0 && gap > minGap * 5; }

    var windows = [{ pts: [pts[0]] }];
    for (var k = 1; k < pts.length; k++) {
      if (isBigGap(gaps[k - 1])) windows.push({ pts: [pts[k]] });
      else windows[windows.length - 1].pts.push(pts[k]);
    }

    var multi = windows.length > 1;
    var GUTTER = multi ? 24 : 0;
    var INSET = 14; // keeps points off the axis line
    var usable = plotW - GUTTER * (windows.length - 1);
    var totalWeight = 0;
    windows.forEach(function (w) { totalWeight += w.pts.length + 1; });

    var cursor = PAD.left;
    windows.forEach(function (w) {
      w.width = (usable * (w.pts.length + 1)) / totalWeight;
      w.x0 = cursor + INSET;
      w.x1 = cursor + w.width - INSET;
      w.left = cursor;
      w.tStart = w.pts[0].t;
      w.span = w.pts[w.pts.length - 1].t - w.tStart;
      cursor += w.width + GUTTER;
    });

    // Map one sample to its x position (a window with no time span is centred)
    function sx(w, t) {
      if (w.span === 0) return (w.x0 + w.x1) / 2;
      return w.x0 + ((t - w.tStart) / w.span) * (w.x1 - w.x0);
    }

    var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img' }, 'lc-svg');
    svg.setAttribute('aria-label',
      'Light curve for ' + curve.name + ': ' + pts.length + ' sampled points');

    svg.appendChild(svgEl('rect', {
      x: PAD.left, y: PAD.top, width: plotW, height: plotH
    }, 'lc-plot-bg'));

    if (multi) {
      windows.forEach(function (w) {
        svg.appendChild(svgEl('rect', {
          x: w.left, y: PAD.top, width: w.width, height: plotH
        }, 'lc-window'));
      });
    }

    // --- Horizontal grid lines + y labels ---
    var yDecimals = decimalsFor(hi - lo);
    for (var i = 0; i <= 4; i++) {
      var v = lo + ((hi - lo) * i) / 4;
      var y = sy(v);
      svg.appendChild(svgEl('line', {
        x1: PAD.left, y1: y, x2: PAD.left + plotW, y2: y
      }, 'lc-grid'));
      svg.appendChild(svgEl('text', {
        x: PAD.left - 10, y: y + 4, 'text-anchor': 'end'
      }, 'lc-tick', v.toFixed(yDecimals)));
    }

    // --- X ticks and titles ---
    var xTitle;
    if (!multi) {
      var only = windows[0];
      if (only.span === 0) {
        xTitle = 'Time (all samples share one timestamp)';
      } else {
        var useHours = only.span < 1;
        var shown = only.span * (useHours ? 24 : 1);
        xTitle = 'Time since first sample (' + (useHours ? 'hours' : 'days') + ')';
        for (var j = 0; j <= 3; j++) {
          var tx = only.x0 + ((only.x1 - only.x0) * j) / 3;
          svg.appendChild(svgEl('line', {
            x1: tx, y1: PAD.top, x2: tx, y2: plotBottom
          }, 'lc-grid lc-grid--x'));
          svg.appendChild(svgEl('text', {
            x: tx, y: plotBottom + 20, 'text-anchor': 'middle'
          }, 'lc-tick', ((shown * j) / 3).toFixed(shown < 10 ? 1 : 0)));
        }
      }
    } else {
      xTitle = 'Time (each block is a separate observing window)';
      windows.forEach(function (w, index) {
        var center = (w.x0 + w.x1) / 2;
        var offset = w.tStart - tMin;
        var offsetLabel = 'day ' + (offset === 0 ? '0' : offset.toFixed(offset < 10 ? 1 : 0));
        var lengthLabel = w.pts.length > 1 ? formatDuration(w.span) + ' window' : '1 sample';

        svg.appendChild(svgEl('text', {
          x: center, y: plotBottom + 20, 'text-anchor': 'middle'
        }, 'lc-tick', offsetLabel));
        svg.appendChild(svgEl('text', {
          x: center, y: plotBottom + 36, 'text-anchor': 'middle'
        }, 'lc-tick lc-tick--sub', lengthLabel));

        if (index > 0) {
          var bx = w.left - GUTTER / 2;
          svg.appendChild(svgEl('line', {
            x1: bx, y1: PAD.top, x2: bx, y2: plotBottom
          }, 'lc-break'));
        }
      });
    }

    // --- Axes and axis titles ---
    svg.appendChild(svgEl('line', {
      x1: PAD.left, y1: PAD.top, x2: PAD.left, y2: plotBottom
    }, 'lc-axis'));
    svg.appendChild(svgEl('line', {
      x1: PAD.left, y1: plotBottom, x2: PAD.left + plotW, y2: plotBottom
    }, 'lc-axis'));
    svg.appendChild(svgEl('text', {
      x: PAD.left + plotW / 2, y: H - 8, 'text-anchor': 'middle'
    }, 'lc-axis-title', xTitle));
    svg.appendChild(svgEl('text', {
      x: 16, y: PAD.top + plotH / 2, 'text-anchor': 'middle',
      transform: 'rotate(-90 16 ' + (PAD.top + plotH / 2) + ')'
    }, 'lc-axis-title', info.inverted ? 'Magnitude (brighter \u2191)' : info.label));

    // --- Dashed baseline at normal brightness ---
    if (info.baseline) {
      var by = sy(1);
      svg.appendChild(svgEl('line', {
        x1: PAD.left, y1: by, x2: PAD.left + plotW, y2: by
      }, 'lc-baseline'));
      svg.appendChild(svgEl('text', {
        x: PAD.left + plotW + 8, y: by + 4, 'text-anchor': 'start'
      }, 'lc-baseline-label', 'baseline'));
    }

    // --- Samples: work out each x/y first so lines and dots agree ---
    var coords = [];
    windows.forEach(function (w) {
      w.pts.forEach(function (p) {
        coords.push({ x: sx(w, p.t), y: sy(p.v), p: p });
      });
    });

    // Lines between samples. A jump between windows is dotted so it does not
    // look like a measured trend.
    for (var s = 1; s < coords.length; s++) {
      var segment = svgEl('line', {
        x1: coords[s - 1].x, y1: coords[s - 1].y,
        x2: coords[s].x, y2: coords[s].y
      }, 'lc-segment' + (isBigGap(gaps[s - 1]) ? ' lc-gap' : ''));
      segment.style.setProperty('--i', s);
      svg.appendChild(segment);
    }

    // Points (the deepest dip is highlighted for flux data)
    var lowIndex = -1;
    if (info.baseline) {
      var lowest = 1;
      pts.forEach(function (p, index) {
        if (p.v < lowest) { lowest = p.v; lowIndex = index; }
      });
    }

    var valueDecimals = Math.max(yDecimals, 4);
    coords.forEach(function (c, index) {
      var dot = svgEl('circle', {
        cx: c.x, cy: c.y, r: 5
      }, 'lc-point' + (index === lowIndex ? ' lc-point--low' : ''));
      dot.style.setProperty('--i', index);
      dot.appendChild(svgEl('title', {},
        '', info.label + ': ' + c.p.v.toFixed(valueDecimals) +
        '\nJD ' + c.p.t.toFixed(3)));
      svg.appendChild(dot);
    });

    // --- Assemble the card ---
    var figure = htmlEl('figure', 'lc-figure');
    figure.appendChild(htmlEl('h3', 'lc-title', 'Light curve'));
    figure.appendChild(htmlEl('span', 'lc-subtitle',
      info.hint ? info.label + ' \u00B7 ' + info.hint : info.label));
    figure.appendChild(svg);

    var caption = htmlEl('figcaption', 'lc-caption');
    caption.appendChild(htmlEl('span', '', pts.length + ' sampled points'));
    if (lowIndex >= 0) {
      var dip = (1 - pts[lowIndex].v) * 100;
      caption.appendChild(htmlEl('span', 'lc-stat',
        'Deepest sample: ' + pts[lowIndex].v.toFixed(4) +
        ' (' + dip.toFixed(1) + '% below baseline)'));
    }
    caption.appendChild(htmlEl('span', '', 'First sample: JD ' + tMin.toFixed(3)));
    if (curve.source) caption.appendChild(htmlEl('span', '', 'Source: ' + curve.source));
    figure.appendChild(caption);

    return figure;
  }

  // ---------- public entry point ----------

  function renderInto(container, planetName) {
    var key = normalizeName(planetName);
    container.dataset.lcFor = key; // ignore late answers if the planet changed
    container.replaceChildren(htmlEl('div', 'lc-empty', 'Loading light curve\u2026'));

    loadCurves()
      .then(function (curves) {
        if (container.dataset.lcFor !== key) return;

        var curve = curves[key];
        if (!curve || curve.points.length === 0) {
          container.replaceChildren(htmlEl('div', 'lc-empty',
            'No light-curve data is available from NASA for this planet.'));
          return;
        }
        container.replaceChildren(drawChart(curve));
      })
      .catch(function (error) {
        if (container.dataset.lcFor !== key) return;
        container.replaceChildren(htmlEl('div', 'lc-empty', 'Unable to load light curve data.'));
        console.error('Light curve:', error);
      });
  }

  window.StellarLightCurve = { render: renderInto };

  // ---------- page hooks ----------

  // Home page: clicking a search result opens the transit section; show the curve there too.
  var results = document.getElementById('results');
  var panel = document.getElementById('light-curve-panel');
  if (results && panel) {
    results.addEventListener('click', function (event) {
      var card = event.target.closest('.result');
      var heading = card && card.querySelector('h2');
      if (heading) renderInto(panel, heading.textContent);
    });
  }

  // Map page: map.js rewrites #planet-info on every marker click, so watch it.
  var info = document.getElementById('planet-info');
  if (info && document.getElementById('exoplanet-map')) {
    new MutationObserver(function () {
      var heading = info.querySelector('h2');
      var name = heading ? heading.textContent.trim() : '';
      if (!name || normalizeName(name) === 'select an exoplanet') return;

      var host = info.querySelector('.lc-host');
      if (host && host.dataset.planet === name) return; // already showing this planet

      host = htmlEl('div', 'lc-host');
      host.dataset.planet = name;
      info.appendChild(host);
      renderInto(host, name);
    }).observe(info, { childList: true });
  }
})();
