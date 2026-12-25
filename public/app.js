(() => {
  'use strict';

  const THEMES = ['phosphor', 'amber', 'synthwave', 'retro-os'];
  const INITIAL_SERVICE_ROWS = 6;

  const state = {
    data: null,
    filter: 'all',
    auto: true,
    timer: null,
    loading: false,
    theme: document.documentElement.dataset.theme || 'phosphor',
    showAllServices: false,
    openServiceId: null,
  };

  const $ = (sel) => document.querySelector(sel);

  function esc(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, Number(n) || 0));
  }

  function fmtBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    const val = n / 1024 ** idx;
    return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${String(h).padStart(2, '0')}h`;
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
    return `${m}m`;
  }

  function fmtRelative(value) {
    const t = typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(t)) return '—';
    const diff = Date.now() - t;
    if (diff < 0) return 'in future';
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  }

  function formatResetDelta(diffMs) {
    if (diffMs <= 0) return 'resets soon';
    const mins = Math.ceil(diffMs / 60000);
    const days = Math.floor(mins / 1440);
    const hours = Math.floor((mins % 1440) / 60);
    const remMins = mins % 60;
    if (days > 0) return `in ${days}d ${hours}h`;
    if (hours > 0) return `in ${hours}h ${remMins}m`;
    return `in ${remMins}m`;
  }

  function fmtResetTime(ms) {
    if (ms == null) return 'no reset data';
    const t = typeof ms === 'number' ? ms : Date.parse(ms);
    if (!Number.isFinite(t)) return 'no reset data';
    const d = new Date(t);
    if (t - Date.now() <= 0) return 'resets soon';
    const timeStr = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
    const dateStr =
      d.toDateString() === new Date().toDateString()
        ? timeStr
        : `${d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}, ${timeStr}`;
    return `${formatResetDelta(t - Date.now())} · ${dateStr}`;
  }

  function fmtClock(ts = Date.now()) {
    return new Date(ts).toLocaleTimeString('en-GB', { hour12: false });
  }

  function fmtTokens(n) {
    const v = Number(n || 0);
    if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
    return String(v);
  }

  function shortVersion(text) {
    const s = String(text || '—');
    return s.replace(/\s*\(Claude Code\)\s*/i, '').replace(/^omp\//i, '').replace(/^v/i, '').slice(0, 18) || '—';
  }

  function displayUrl(url) {
    return String(url || '')
      .replace(/^https?:\/\//i, '')
      .replace(/\/$/, '');
  }

  function safeHref(url) {
    try {
      const parsed = new URL(String(url || ''));
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
    } catch {
      return '';
    }
  }

  function urlTag(local) {
    return `<span class="url-tag">${local ? 'LOCAL' : 'TAILNET'}</span>`;
  }

  function serviceLinkHtml(url) {
    const href = safeHref(url?.url);
    if (!href) return '';
    return `<a class="svc-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="Open ${esc(href)} in a new tab" aria-label="Open ${esc(href)} in a new tab">${urlTag(Boolean(url?.localOnly))}<span class="url-text">${esc(displayUrl(href))}</span><span class="url-go" aria-hidden="true">↗</span></a>`;
  }

  function endpointLinkHtml(url) {
    const href = safeHref(url?.url);
    if (!href) return '';
    return `<span class="detail-url">
      <a class="detail-url-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="Open ${esc(href)} in a new tab" aria-label="Open ${esc(href)} in a new tab">${urlTag(Boolean(url?.localOnly))}<span class="url-text">${esc(href)}</span><span class="url-go" aria-hidden="true">↗</span></a>
      <button type="button" class="copy-btn detail-copy-btn" data-copy="${esc(href)}" title="Copy ${esc(href)}">COPY</button>
    </span>`;
  }

  function prettyLabel(label) {
    const s = String(label || '');
    return s
      .replace(/\bWINDOW\b/i, '')
      .replace(/\bLIMIT\b/i, '')
      .replace(/\b(5|7)[ -]?HOUR\b/i, (m) => `${m.match(/\d+/)[0]}-hour`)
      .replace(/\bWEEKLY\b/i, 'weekly')
      .replace(/\bMONTHLY\b/i, 'monthly')
      .replace(/\b7-DAY\b/i, '7-day')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // --------------------------------------------------------------- themes

  function applyTheme(theme, { persist = false } = {}) {
    const next = THEMES.includes(theme) ? theme : 'phosphor';
    state.theme = next;
    document.documentElement.dataset.theme = next;
    document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
      const active = btn.getAttribute('data-theme-choice') === next;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if (persist) {
      try {
        localStorage.setItem('control-deck-theme', next);
      } catch {
        /* private mode */
      }
    }
  }

  function initThemes() {
    applyTheme(state.theme, { persist: false });
    document.addEventListener('click', (event) => {
      const themeBtn = event.target.closest('[data-theme-choice]');
      if (!themeBtn) return;
      applyTheme(themeBtn.getAttribute('data-theme-choice') || 'phosphor', { persist: true });
    });
  }

  // ---------------------------------------------------------------- fetch

  async function loadStatus() {
    if (state.loading) return;
    state.loading = true;
    clearTimeout(state.timer);
    state.timer = null;
    const btn = $('#refresh-btn');
    const led = $('#sync-led');
    const sync = $('#sync-state');
    if (btn) btn.classList.add('busy');
    if (led) led.className = 'led warn';
    if (sync) sync.textContent = 'SYNCING…';
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.data = data;
      render(data);
      if (led) led.className = 'led good';
      if (sync) sync.textContent = `LIVE · ${fmtClock()}`;
      const footer = $('#footer-msg');
      if (footer) footer.textContent = data.meta?.scanning ? 'BACKGROUND SCANS RUNNING' : 'LAST SYNC ' + fmtClock(data.meta?.generatedAt || Date.now());
    } catch (err) {
      if (led) led.className = 'led bad';
      if (sync) sync.textContent = `LINK ERR · ${String(err.message || err).slice(0, 22)}`;
      const footer = $('#footer-msg');
      if (footer) footer.textContent = `UPLINK ERROR: ${String(err.message || err)}`;
    } finally {
      state.loading = false;
      if (btn) btn.classList.remove('busy');
      if (state.auto) {
        const delay = state.data?.meta?.scanning ? 4500 : 10000;
        state.timer = setTimeout(() => loadStatus(), delay);
      }
    }
  }

  // --------------------------------------------------------------- render

  function render(data) {
    const host = data.host || {};
    const hostname = host.hostname || 'homelab';
    const brandHost = $('#brand-host');
    if (brandHost) brandHost.textContent = hostname.toUpperCase();
    document.title = `CONTROL DECK // ${hostname.toUpperCase()}`;
    renderHud(data);
    renderKpis(data);
    renderServices(data);
    renderMcp(data);
    renderListeners(data);
    renderTailscale(data);
    renderUsage(data);
    renderAgents(data);
  }

  function renderHud(data) {
    const host = data.host || {};
    const tail = data.tailscale || {};
    const magic = tail.magicHost || tail.primary?.dnsName || '—';
    const load = Array.isArray(host.load) ? host.load[0]?.toFixed(2) : '—';
    const memPct = Number(host.mem?.pct || 0).toFixed(0);
    const disk = host.disk ? `${fmtBytes(host.disk.used)} / ${fmtBytes(host.disk.total)}` : '—';
    const deck = data.meta?.dashboardListen || '0.0.0.0:2205';
    const strip = $('#hud-strip');
    if (strip) {
      strip.innerHTML = `
        <span>◈ SYSTEM ONLINE</span>
        <span>◈ HOST ${esc(host.hostname || '—')}</span>
        <span>◈ UP ${esc(fmtDuration(host.uptime))}</span>
        <span>◈ LOAD ${esc(load)}</span>
        <span>◈ MEM ${esc(memPct)}%</span>
        <span>◈ DISK ${esc(disk)}</span>
        <span>◈ TAILNET ${esc(magic)}</span>
        <span>◈ DECK ${esc(deck)}</span>
        <span>◈ SYNC ${esc(fmtClock(data.meta?.generatedAt || Date.now()))}</span>
      `;
    }
  }

  function renderKpis(data) {
    const services = data.services || [];
    const up = services.filter((s) => s.status === 'up').length;
    const degraded = services.filter((s) => s.status === 'degraded').length;
    const down = services.filter((s) => s.status === 'down').length;
    const containers = data.docker?.containers || [];
    const dockerUp = containers.filter((c) => String(c.state || '').toLowerCase() === 'running').length;
    const dockerBad = containers.filter((c) => c.health === 'unhealthy').length;
    const paseo = data.agents?.paseo || {};
    const counts = paseo.counts || {};
    const totalAgents = paseo.total || 0;
    const activeAgents =
      (counts.idle || 0) + (counts.running || 0) + (counts.working || 0) + (counts.starting || 0);
    const claude = data.mcp?.claude || {};
    const omp = data.mcp?.omp || {};
    const claudeLocal = (claude.servers || []).filter((s) => s.source !== 'claude.ai');
    const claudeOk = claudeLocal.filter((s) => s.status === 'connected').length;
    const ompServers = omp.servers || [];
    const ompOk = ompServers.filter((s) => ['connected', 'configured', 'oauth_stored'].includes(s.status)).length;
    const totalMcp = claudeLocal.length + ompServers.length;
    const okMcp = claudeOk + ompOk;
    const svcClass = down > 0 ? 'bad' : degraded > 0 ? 'warn' : 'good';
    const dockerClass = !data.docker?.available ? 'bad' : dockerBad > 0 ? 'warn' : 'good';
    const agentClass = !paseo.available ? 'warn' : activeAgents > 0 ? 'good' : '';
    const mcpClass = totalMcp === 0 ? '' : okMcp === totalMcp ? 'good' : okMcp >= totalMcp / 2 ? 'warn' : 'bad';
    const grid = $('#kpi-grid');
    if (!grid) return;
    grid.innerHTML = `
      <div class="kpi-card ${svcClass}">
        <div class="kpi-label"><span>SERVICES</span><b>${services.length ? `${services.length} TRACKED` : '—'}</b></div>
        <div class="kpi-value">${up}<em>/${services.length} up</em></div>
        <div class="kpi-sub">${degraded} degraded · ${down} down</div>
      </div>
      <div class="kpi-card ${dockerClass}">
        <div class="kpi-label"><span>CONTAINERS</span><b>${data.docker?.available ? 'DOCKER' : 'UNAVAILABLE'}</b></div>
        <div class="kpi-value">${dockerUp}<em>/${containers.length}</em></div>
        <div class="kpi-sub">${dockerBad ? `${dockerBad} unhealthy` : 'all healthy'}</div>
      </div>
      <div class="kpi-card ${agentClass}">
        <div class="kpi-label"><span>AGENTS</span><b>PASEO</b></div>
        <div class="kpi-value">${activeAgents}<em>active</em></div>
        <div class="kpi-sub">${totalAgents} total · ${counts.closed || 0} closed</div>
      </div>
      <div class="kpi-card ${mcpClass}">
        <div class="kpi-label"><span>MCP LINKS</span><b>CLAUDE + OMP</b></div>
        <div class="kpi-value">${okMcp}<em>/${totalMcp}</em></div>
        <div class="kpi-sub">claude ${claudeOk}/${claudeLocal.length} · omp ${ompOk}/${ompServers.length}${claude.scanning ? ' · scanning…' : ''}</div>
      </div>
    `;
  }

  // ------------------------------------------------------------- services

  function serviceHealthText(svc) {
    const prefix = svc.status === 'up' ? 'UP' : (svc.status || 'DOWN').toUpperCase();
    if (svc.probe?.latencyMs != null) return `${prefix} · ${svc.probe.latencyMs}ms`;
    return prefix;
  }

  function serviceProbeText(svc) {
    if (svc.probe) {
      const lat = svc.probe.latencyMs != null ? ` · ${svc.probe.latencyMs}ms` : '';
      return `${svc.probe.detail || (svc.probe.ok ? 'ok' : 'down')}${lat}`;
    }
    if (svc.containerHealth) return `docker health · ${svc.containerHealth}`;
    return svc.statusText || '—';
  }

  function serviceDetailHtml(svc) {
    const ports = (svc.ports || []).map((p) => `${p.port}/${p.proto || 'tcp'}`).join(', ') || '—';
    const urls = svc.urls || [];
    const ref = [svc.ref, svc.image].filter(Boolean).join(' · ');
    const probe = svc.probe ? serviceProbeText(svc) : svc.containerHealth ? `docker · ${svc.containerHealth}` : svc.statusText || '—';
    const error = svc.error ? `<div class="detail-block wide"><span class="detail-label">ERROR</span><span class="detail-value">${esc(svc.error)}</span></div>` : '';
    const endpoints = urls.map(endpointLinkHtml).filter(Boolean).join('');
    return `
      <div class="svc-detail">
        <div class="detail-block wide">
          <span class="detail-label">Description</span>
          <p class="detail-desc">${esc(svc.description || '—')}</p>
        </div>
        <div class="detail-block"><span class="detail-label">Ports</span><span class="detail-value">${esc(ports)}</span></div>
        <div class="detail-block"><span class="detail-label">Health</span><span class="detail-value">${esc(probe)}</span></div>
        <div class="detail-block"><span class="detail-label">PID / Ref</span><span class="detail-value">${esc([svc.pid ?? null, ref].filter((v) => v != null && v !== '').join(' · ') || '—')}</span></div>
        <div class="detail-block"><span class="detail-label">${svc.kind === 'docker' ? 'Uptime' : 'State'}</span><span class="detail-value">${esc(svc.kind === 'docker' ? svc.uptime || svc.statusText || '—' : svc.statusText || '—')}</span></div>
        ${
          endpoints
            ? `<div class="detail-block wide">
                <span class="detail-label">Endpoints${svc.tailscaleDomain ? ` · ${esc(svc.tailscaleDomain)}` : ''}</span>
                <div class="detail-actions">${endpoints}</div>
              </div>`
            : ''
        }
        ${error}
      </div>`;
  }

  function renderServices(data) {
    const all = data.services || [];
    const filters = [
      { id: 'all', label: `ALL ${all.length}`, match: () => true },
      { id: 'docker', label: `DOCKER ${all.filter((s) => s.kind === 'docker').length}`, match: (s) => s.kind === 'docker' },
      { id: 'systemd', label: `SYSTEMD ${all.filter((s) => s.kind === 'systemd').length}`, match: (s) => s.kind === 'systemd' },
      { id: 'issues', label: `ISSUES ${all.filter((s) => s.status !== 'up').length}`, match: (s) => s.status !== 'up' },
    ];
    if (!filters.some((f) => f.id === state.filter)) state.filter = 'all';
    const activeFilter = filters.find((f) => f.id === state.filter) || filters[0];
    const count = $('#services-count');
    if (count) count.textContent = String(all.length).padStart(2, '0');
    const filterRow = $('#service-filters');
    if (filterRow) {
      filterRow.innerHTML = filters
        .map(
          (f) =>
            `<button type="button" class="filter-btn ${f.id === state.filter ? 'active' : ''}" data-filter="${f.id}">${esc(f.label)}</button>`,
        )
        .join('');
    }
    const list = $('#services-list');
    const more = $('#services-more');
    if (!list) return;
    const matching = all.filter(activeFilter.match);
    const limited = !state.showAllServices && matching.length > INITIAL_SERVICE_ROWS;
    const visible = limited ? matching.slice(0, INITIAL_SERVICE_ROWS) : matching;
    if (!visible.length) {
      list.innerHTML = `<div class="empty-state">NO SIGNALS IN THIS CHANNEL</div>`;
    } else {
      list.innerHTML = visible
        .map((svc) => {
          const open = state.openServiceId === svc.id;
          const portText = svc.ports?.length ? `:${svc.ports[0].port}` : '—';
          const url = (svc.urls || [])[0];
          const renderedLink = url ? serviceLinkHtml(url) : '';
          const linkHtml = renderedLink || `<span class="svc-link svc-link-empty"><span class="url-tag">ENDPOINT</span>—</span>`;
          const cls = `status-${svc.status || 'down'}`;
          const detailTitle = [svc.description, svc.error, svc.probe?.detail]
            .filter(Boolean)
            .join(' · ');
          return `
            <div class="svc-item ${open ? 'open' : ''}">
              <div class="svc-row ${cls}" data-svc-toggle="${esc(svc.id)}" title="${esc(detailTitle)}">
                <span class="svc-dot" aria-hidden="true"></span>
                <span class="svc-main">
                  <span class="svc-name">${esc(svc.name)}</span>
                  <span class="svc-kicker">${esc(svc.kind)} · ${esc(svc.category || 'service')}</span>
                </span>
                <span class="svc-port">${esc(portText)}</span>
                ${linkHtml}
                <button type="button" class="svc-health" aria-expanded="${open}" title="Toggle details for ${esc(svc.name)}">
                  ${esc(serviceHealthText(svc))}<span class="chev" aria-hidden="true">▾</span>
                </button>
              </div>
              ${open ? serviceDetailHtml(svc) : ''}
            </div>`;
        })
        .join('');
    }
    if (more) {
      const threads = data.listeners?.listeners?.length ?? 0;
      const tail = `TCP LISTENERS ${threads} · MCP AUTH MATRIX ↑`;
      if (matching.length > INITIAL_SERVICE_ROWS) {
        const remaining = matching.length - INITIAL_SERVICE_ROWS;
        more.innerHTML = `
          <div class="more-line">
            <button type="button" class="more-btn" data-show-all>${state.showAllServices ? 'SHOW LESS' : `+ ${remaining} more services · SHOW ALL`}</button>
            <span>${esc(tail)}</span>
          </div>`;
      } else {
        more.innerHTML = `<div class="more-line"><b>${matching.length} service${matching.length === 1 ? '' : 's'} shown</b><span>${esc(tail)}</span></div>`;
      }
    }
  }

  // ------------------------------------------------------------------ mcp

  function mcpItemClass(status) {
    if (['connected', 'configured', 'oauth_stored', 'key_set'].includes(status)) return 'good';
    if (['auth_needed', 'missing_env'].includes(status)) return 'warn';
    if (['auth_error', 'error', 'unreachable'].includes(status)) return 'bad';
    return 'muted';
  }

  function mcpStatusLabel(status) {
    const map = {
      connected: 'CONNECTED',
      configured: 'CONFIGURED',
      oauth_stored: 'OAUTH STORED',
      key_set: 'KEY SET',
      auth_needed: 'AUTH NEEDED',
      missing_env: 'MISSING ENV',
      auth_error: 'REJECTED',
      error: 'ERROR',
      unreachable: 'UNREACHABLE',
      disabled: 'DISABLED',
      unchecked: 'UNCHECKED',
      unknown: 'UNKNOWN',
    };
    return map[status] || String(status || 'UNKNOWN').toUpperCase();
  }

  function renderMcpItem(server) {
    const cls = mcpItemClass(server.status);
    const title = `${server.name} · ${server.target || ''}${server.detail ? ` · ${server.detail}` : ''}`;
    return `
      <li class="mcp-item ${cls}" title="${esc(title)}">
        <span class="dot"></span>
        <div class="mcp-item-main">
          <span class="mcp-name">${esc(server.name)}</span>
          <span class="mcp-target">${esc(server.target || server.detail || '—')}</span>
        </div>
        <span class="mcp-status-text">${esc(mcpStatusLabel(server.status))}</span>
      </li>`;
  }

  function renderOmpServer(server) {
    const cls = mcpItemClass(server.status);
    const title = `${server.name} · ${server.target || ''}${server.detail ? ` · ${server.detail}` : ''}`;
    return `
      <li class="mcp-item ${cls}" title="${esc(title)}">
        <span class="dot"></span>
        <div class="mcp-item-main">
          <span class="mcp-name">${esc(server.name)}</span>
          <span class="mcp-target">${esc(server.transport || 'http')} · ${esc(server.detail || server.target || '—')}</span>
        </div>
        <span class="mcp-status-text">${esc(mcpStatusLabel(server.status))}</span>
      </li>`;
  }

  function renderMcp(data) {
    const versions = data.versions || {};
    const tv = $('#tool-versions');
    if (tv) {
      tv.innerHTML = `
        <span class="version-chip">CLAUDE <b>${esc(shortVersion(versions.claude))}</b></span>
        <span class="version-chip">OMP <b>${esc(shortVersion(versions.omp))}</b></span>
        <span class="version-chip">PASEO <b>${esc(shortVersion(versions.paseo))}</b></span>
        <span class="version-chip">NODE <b>${esc(versions.node || '—')}</b></span>`;
    }

    const claude = data.mcp?.claude || {};
    const omp = data.mcp?.omp || {};
    const claudeServers = claude.servers || [];
    const local = claudeServers.filter((s) => s.source !== 'claude.ai');
    const connectors = claudeServers.filter((s) => s.source === 'claude.ai');
    const claudeOk = local.filter((s) => s.status === 'connected').length;
    const claudeAuth = local.filter((s) => s.status === 'auth_needed').length;

    const claudeEl = $('#mcp-claude');
    if (claudeEl) {
      const summary = claude.summary
        ? [
            `<span class="badge good">${claude.summary.connected} CONNECTED</span>`,
            `<span class="badge warn">${claude.summary.authNeeded} AUTH NEEDED</span>`,
            claude.summary.other ? `<span class="badge dim">${claude.summary.other} OTHER</span>` : '',
          ].join('')
        : `<span class="badge dim">SCANNING…</span>`;
      const err = claude.error ? `<div class="usage-error">${esc(claude.error)}</div>` : '';
      const scanNote = claude.scanning ? `<div class="mcp-warning">Health scan running in background…</div>` : '';
      claudeEl.innerHTML = `
        <div class="mcp-col-head">
          <div class="mcp-provider">CLAUDE CODE <small>~/.claude.json · local MCP servers</small></div>
          <span class="badge ${claudeOk === local.length && local.length ? 'good' : claudeAuth ? 'warn' : 'dim'}">${claudeOk}/${local.length}</span>
        </div>
        <div class="mcp-summary">${summary}</div>
        ${err}${scanNote}
        <ul class="mcp-list mcp-main-list">${
          local.length
            ? local.map(renderMcpItem).join('')
            : '<li class="mcp-item muted"><span class="dot"></span><div class="mcp-item-main"><span class="mcp-name">No local MCP servers found</span></div></li>'
        }</ul>
        ${
          connectors.length
            ? `<details class="mcp-details">
                <summary>claude.ai connectors (${connectors.filter((c) => c.status === 'connected').length}/${connectors.length} connected)</summary>
                <ul class="mcp-list">${connectors.map(renderMcpItem).join('')}</ul>
              </details>`
            : ''
        }`;
    }

    const ompServers = omp.servers || [];
    const ompOk = ompServers.filter((s) => ['connected', 'configured', 'oauth_stored'].includes(s.status)).length;
    const ompWarn = ompServers.filter((s) => ['auth_needed', 'missing_env'].includes(s.status)).length;
    const ompBad = ompServers.filter((s) => ['auth_error', 'error', 'unreachable'].includes(s.status)).length;
    const ompEl = $('#mcp-omp');
    if (ompEl) {
      const summary = omp.summary
        ? [
            `<span class="badge good">${omp.summary.connected} READY</span>`,
            `<span class="badge warn">${omp.summary.authNeeded} NEED ATTENTION</span>`,
            omp.summary.other ? `<span class="badge dim">${omp.summary.other} OTHER</span>` : '',
          ].join('')
        : `<span class="badge dim">WAITING…</span>`;
      const err = omp.error ? `<div class="usage-error">${esc(omp.error)}</div>` : '';
      ompEl.innerHTML = `
        <div class="mcp-col-head">
          <div class="mcp-provider">OMP <small>~/.omp/agent/mcp.json · auth status</small></div>
          <span class="badge ${ompOk === ompServers.length && ompServers.length ? 'good' : ompWarn || ompBad ? 'warn' : 'dim'}">${ompOk}/${ompServers.length}</span>
        </div>
        <div class="mcp-summary">${summary}</div>
        ${err}
        <ul class="mcp-list mcp-main-list">${
          ompServers.length
            ? ompServers.map(renderOmpServer).join('')
            : '<li class="mcp-item muted"><span class="dot"></span><div class="mcp-item-main"><span class="mcp-name">No omp MCP servers configured</span></div></li>'
        }</ul>
        ${ompBad ? `<div class="mcp-warning">${ompBad} omp server${ompBad === 1 ? '' : 's'} failing auth/reachability — see REJECTED / UNREACHABLE rows.</div>` : ''}`;
    }

    const summaryEl = $('#mcp-summary');
    if (summaryEl) {
      summaryEl.textContent = `CLAUDE ${claudeOk}/${local.length} · OMP ${ompOk}/${ompServers.length}`;
    }
  }

  // ----------------------------------------------------------- listeners

  function renderListeners(data) {
    const listeners = data.listeners?.listeners || [];
    const count = $('#listeners-count');
    if (count) count.textContent = `${listeners.length} LISTEN`;
    const wrap = $('#listeners-wrap');
    if (!wrap) return;
    if (!data.listeners?.available) {
      wrap.innerHTML = `<div class="usage-error">ss unavailable: ${esc(data.listeners?.error || 'unknown error')}</div>`;
      return;
    }
    if (!listeners.length) {
      wrap.innerHTML = `<div class="empty-state">NO LISTENERS</div>`;
      return;
    }
    wrap.innerHTML = `
      <table class="listeners-table">
        <thead><tr><th>PORT</th><th>BIND</th><th>PROCESS</th><th>PID</th></tr></thead>
        <tbody>
          ${listeners
            .map(
              (l) => `
            <tr>
              <td class="port">${esc(l.port)}</td>
              <td>${esc(l.addr)}</td>
              <td class="dim">${esc(l.process || '—')}</td>
              <td class="dim">${esc(l.pid ?? '—')}</td>
            </tr>`,
            )
            .join('')}
        </tbody>
      </table>`;
  }

  // ----------------------------------------------------------- tailscale

  function primaryIp(ips) {
    return (Array.isArray(ips) ? ips : []).find((ip) => !String(ip).includes(':')) || '—';
  }

  function renderTailCard(tail, tag, secondary = false) {
    if (!tail || tail.available === false) {
      return secondary
        ? `<div class="tail-error">Secondary tailnet unavailable${tail?.error ? `: ${esc(tail.error)}` : ''}.</div>`
        : `<div class="tail-error">Tailscale unavailable: ${esc(tail?.error || 'no response')}</div>`;
    }
    const dns = tail.magicDns || tail.dnsName || '—';
    const peers = `${tail.peersOnline ?? '—'} / ${tail.peersTotal ?? '—'} online`;
    return `
      <div class="tail-card ${secondary ? 'secondary' : ''}">
        <div class="tail-head">
          <span class="tail-name">${esc(tail.node || '—')}</span>
          <span class="tail-tag">${esc(tag)}</span>
        </div>
        <div class="tail-dns">
          <span>◎</span>
          <code>${esc(dns)}</code>
          ${dns !== '—' ? `<button type="button" class="copy-btn" data-copy="${esc(dns)}">COPY</button>` : ''}
        </div>
        <div class="tail-kv">
          <div class="tail-fact"><span>IP</span><b title="${esc((tail.ips || []).join(', '))}">${esc(primaryIp(tail.ips))}</b></div>
          <div class="tail-fact"><span>ACCOUNT</span><b title="${esc(tail.account || '')}">${esc(tail.account || '—')}</b></div>
          <div class="tail-fact"><span>PEERS</span><b>${esc(peers)}</b></div>
          <div class="tail-fact"><span>TAILNET</span><b title="${esc(tail.tailnet || '')}">${esc(tail.tailnet || '—')}</b></div>
        </div>
      </div>`;
  }

  function renderTailscale(data) {
    const body = $('#tailscale-body');
    if (!body) return;
    const tail = data.tailscale || {};
    body.innerHTML = [renderTailCard(tail.primary, 'PRIMARY'), tail.secondary ? renderTailCard(tail.secondary, 'SECONDARY · SOCKS', true) : '']
      .filter(Boolean)
      .join('');
  }

  // --------------------------------------------------------------- usage

  function usageBarClass(pct) {
    if (pct >= 90) return 'bad';
    if (pct >= 70) return 'warn';
    return '';
  }

  function usageWindowHtml({ label, pct, valueText, resetsAt }) {
    const p = clamp(pct, 0, 100);
    return `
      <div class="usage-window">
        <div class="usage-row"><span>${esc(label)}</span><b>${esc(valueText)}</b></div>
        <div class="usage-track"><div class="usage-fill ${usageBarClass(p)}" style="width:${p}%"></div></div>
        ${resetsAt ? `<div class="usage-reset">RESETS ${esc(fmtResetTime(resetsAt))}</div>` : ''}
      </div>`;
  }

  function renderClaudeUsage(claude) {
    if (!claude) return '';
    if (claude.scanning) {
      return `<div class="usage-block"><div class="usage-head"><span class="usage-title">CLAUDE CODE</span><span class="usage-plan">SCANNING…</span></div><div class="usage-error">Fetching Anthropic usage…</div></div>`;
    }
    if (!claude.available) {
      return `<div class="usage-block"><div class="usage-head"><span class="usage-title">CLAUDE CODE</span><span class="usage-plan">${esc((claude.plan || '—').toUpperCase())}</span></div><div class="usage-error">${esc(claude.error || 'usage unavailable')}</div></div>`;
    }
    const windows = claude.windows || [];
    return `
      <div class="usage-block">
        <div class="usage-head">
          <span class="usage-title">CLAUDE CODE</span>
          <span class="usage-plan">${esc((claude.plan || 'plan').toUpperCase())}</span>
        </div>
        ${
          windows.length
            ? windows
                .map((w) => {
                  const pct = clamp(w.utilization, 0, 100);
                  return usageWindowHtml({
                    label: `Claude · ${prettyLabel(w.label)}`,
                    pct,
                    valueText: `${pct.toFixed(pct < 10 ? 1 : 0)}%`,
                    resetsAt: w.resetsAt,
                  });
                })
                .join('')
            : `<div class="usage-error">No quota windows returned.</div>`
        }
      </div>`;
  }

  function renderOmpUsage(omp) {
    if (!omp) return '';
    if (omp.scanning) {
      return `<div class="usage-block"><div class="usage-head"><span class="usage-title">OMP // PROVIDERS</span><span class="usage-plan">SCANNING…</span></div><div class="usage-error">Fetching provider limits…</div></div>`;
    }
    if (!omp.available) {
      return `<div class="usage-block"><div class="usage-head"><span class="usage-title">OMP // PROVIDERS</span><span class="usage-plan">UNAVAILABLE</span></div><div class="usage-error">${esc(omp.error || 'omp usage unavailable')}</div></div>`;
    }
    const reports = omp.reports || [];
    if (!reports.length) {
      return `<div class="usage-block"><div class="usage-head"><span class="usage-title">OMP // PROVIDERS</span><span class="usage-plan">NO REPORTS</span></div><div class="usage-error">No provider usage reports returned.</div></div>`;
    }
    return reports
      .map((rep) => {
        const limits = rep.limits || [];
        return `
          <div class="usage-block">
            <div class="usage-head">
              <span class="usage-title">${esc(rep.provider === 'opencode-go' ? 'OPENCODE GO' : String(rep.provider || 'PROVIDER').toUpperCase())}</span>
              <span class="usage-plan">${esc(rep.plan || 'plan')}</span>
            </div>
            ${limits
              .map((l) => {
                const pct = clamp(l.unit === 'percent' ? l.used : (l.usedFraction ?? l.used ?? 0) * 100, 0, 100);
                const valueText = l.unit === 'percent' ? `${Number(l.used).toFixed(Number(l.used) < 10 ? 1 : 0)}%` : `${l.used} ${l.unit}`;
                return usageWindowHtml({
                  label: prettyLabel(l.label),
                  pct,
                  valueText,
                  resetsAt: l.resetsAt,
                });
              })
              .join('')}
          </div>`;
      })
      .join('');
  }

  function renderLocalStats(stats) {
    if (!stats) return '';
    if (stats.scanning) {
      return `<details class="mini-details"><summary>LOCAL LEDGER · SCANNING…</summary></details>`;
    }
    if (!stats.available) {
      return `<details class="mini-details"><summary>LOCAL LEDGER · UNAVAILABLE</summary><div class="usage-error">${esc(stats.error || 'stats unavailable')}</div></details>`;
    }
    return `
      <details class="mini-details">
        <summary>LOCAL LEDGER · TOKENS &amp; COST</summary>
        <div class="local-stats">
          <div class="local-stat"><span>REQUESTS</span><b>${esc(stats.requests ?? 0)}</b></div>
          <div class="local-stat"><span>COST</span><b>$${Number(stats.totalCost || 0).toFixed(4)}</b></div>
          <div class="local-stat"><span>TOKENS</span><b>${esc(fmtTokens(stats.totalTokens))}</b></div>
          <div class="local-stat"><span>CACHE HIT</span><b>${(Number(stats.cacheRate || 0) * 100).toFixed(1)}%</b></div>
        </div>
      </details>`;
  }

  function renderUsage(data) {
    const body = $('#usage-body');
    if (!body) return;
    const usage = data.usage || {};
    body.innerHTML = renderClaudeUsage(usage.claude) + renderOmpUsage(usage.omp) + renderLocalStats(usage.local);
    const note = $('#usage-note');
    if (note) note.textContent = data.meta?.scanning ? 'REFRESHING' : 'LIVE LIMITS';
  }

  // -------------------------------------------------------------- agents

  function renderAgents(data) {
    const body = $('#agents-body');
    const note = $('#agents-note');
    if (!body) return;
    const paseo = data.agents?.paseo || {};
    if (note) note.textContent = paseo.available ? `PASEO · ${paseo.total ?? 0}` : 'PASEO';
    if (!paseo.available) {
      body.innerHTML = `<div class="usage-error">Paseo unavailable: ${esc(paseo.error || 'no response')}</div>`;
      return;
    }
    const summary = Object.entries(paseo.counts || {})
      .sort((a, b) => b[1] - a[1])
      .map(
        ([status, count]) =>
          `<span class="badge ${status === 'idle' || status === 'running' || status === 'working' ? 'good' : status === 'error' || status === 'failed' ? 'bad' : 'dim'}">${esc(count)} ${esc(status)}</span>`,
      )
      .join('');
    const renderAgentRow = (a) => {
      const dot = ['idle', 'running', 'working', 'closed', 'error', 'failed'].includes(a.status) ? a.status : '';
      const extra = [a.background ? 'background' : '', a.waitingOn ? `waiting on ${a.waitingOn}` : '']
        .filter(Boolean)
        .join(' · ');
      return `
        <div class="agent-row">
          <span class="agent-dot ${esc(dot)}"></span>
          <div class="agent-main">
            <div class="agent-name" title="${esc(a.name)}">${esc(a.name)}</div>
            <div class="agent-meta">
              <span>${esc((a.provider || '—').replace('claude/', 'c:'))}</span>
              <span>${esc(a.cwd || '—')}</span>
              <span>${esc(fmtRelative(a.updatedAt))}</span>
              ${extra ? `<span>${esc(extra)}</span>` : ''}
            </div>
          </div>
          <span class="agent-status">${esc(a.status || '—')}</span>
        </div>`;
    };
    const agents = paseo.agents || [];
    const visibleAgents = agents.slice(0, 4);
    const hiddenAgents = agents.slice(4);
    const rows = visibleAgents.map(renderAgentRow).join('');
    const extraRows = hiddenAgents.map(renderAgentRow).join('');
    body.innerHTML = `
      <div class="agent-summary">${summary || '<span class="badge dim">0 AGENTS</span>'}</div>
      <div class="agents-list">${rows || '<div class="empty-state">NO AGENTS IN ROSTER</div>'}</div>
      ${
        hiddenAgents.length
          ? `<details class="mini-details">
              <summary>+ ${hiddenAgents.length} more agent${hiddenAgents.length === 1 ? '' : 's'} · SHOW ALL</summary>
              <div class="agents-list">${extraRows}</div>
            </details>`
          : ''
      }`;
  }

  // -------------------------------------------------------------- events

  document.addEventListener('click', (event) => {
    if (event.target.closest('a[href]')) return;
    const copyBtn = event.target.closest('[data-copy]');
    if (copyBtn) {
      const text = copyBtn.getAttribute('data-copy') || '';
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(() => {
            const old = copyBtn.textContent;
            copyBtn.textContent = 'COPIED';
            setTimeout(() => {
              copyBtn.textContent = old;
            }, 900);
          })
          .catch(() => {});
      }
      return;
    }
    const filterBtn = event.target.closest('[data-filter]');
    if (filterBtn) {
      state.filter = filterBtn.getAttribute('data-filter') || 'all';
      state.showAllServices = false;
      state.openServiceId = null;
      if (state.data) renderServices(state.data);
      return;
    }
    if (event.target.closest('[data-show-all]')) {
      state.showAllServices = !state.showAllServices;
      if (state.data) renderServices(state.data);
      return;
    }
    const svcToggle = event.target.closest('[data-svc-toggle]');
    if (svcToggle) {
      const id = svcToggle.getAttribute('data-svc-toggle');
      state.openServiceId = state.openServiceId === id ? null : id;
      if (state.data) renderServices(state.data);
    }
  });

  document.addEventListener('keydown', (event) => {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'r' || event.key === 'R') {
      event.preventDefault();
      loadStatus();
    } else if (event.key === 't' || event.key === 'T') {
      event.preventDefault();
      const idx = THEMES.indexOf(state.theme);
      applyTheme(THEMES[(idx + 1) % THEMES.length], { persist: true });
    }
  });

  function tickClock() {
    const clock = $('#clock');
    if (clock) clock.textContent = fmtClock();
    const taskClock = $('#taskbar-clock');
    if (taskClock) taskClock.textContent = fmtClock().slice(0, 5);
  }

  function initEdges() {
    const refresh = $('#refresh-btn');
    if (refresh) refresh.addEventListener('click', () => loadStatus());
    const auto = $('#auto-btn');
    if (auto) {
      auto.addEventListener('click', () => {
        state.auto = !state.auto;
        auto.classList.toggle('on', state.auto);
        auto.textContent = state.auto ? 'AUTO 10s' : 'AUTO OFF';
        clearTimeout(state.timer);
        if (state.auto) {
          state.timer = setTimeout(() => loadStatus(), 1000);
        } else {
          state.timer = null;
        }
      });
    }
  }

  initThemes();
  initEdges();
  tickClock();
  setInterval(tickClock, 1000);
  loadStatus();
})();
