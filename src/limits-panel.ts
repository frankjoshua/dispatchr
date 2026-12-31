// The Limits panel: how much of each AI subscription is left, and when it comes back.

import { ago, esc } from './format';
import { countdown, isStale, percentLeft, readWindow, type LimitAccount, type LimitWindow, type Pace } from './limits';
import type { Limits } from './limits-store';
import { serviceById } from './service';

const PACE: Record<Pace, { label: string; icon: string; title: string }> = {
  spare: { label: 'Room to spare', icon: '▲', title: 'More is left than even use would leave' },
  on: { label: 'On pace', icon: '●', title: 'Lasts about until the reset at this rate' },
  slight: { label: 'Slightly below pace', icon: '▼', title: 'A little less is left than even use would leave' },
  below: { label: 'Below pace', icon: '▼', title: 'Likely to run out before the reset at this rate' },
  far: { label: 'Far below pace', icon: '▼', title: 'Likely to run out long before the reset at this rate' },
};

/** Subscriptions people know by the tool's name, not by the company whose models it runs. */
const NAMES: Record<string, string> = { 'google-antigravity': 'Antigravity' };

function resetTime(iso: string, now: number): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (at.toDateString() === new Date(now).toDateString()) return time;
  // Within a week the weekday is enough; further out it would be ambiguous.
  const near = at.getTime() - now < 6 * 86_400_000;
  return `${at.toLocaleDateString([], near ? { weekday: 'short' } : { month: 'short', day: 'numeric' })} ${time}`;
}

function windowHtml(w: LimitWindow, stale: boolean, now: number): string {
  const r = readWindow(w, stale, now);
  const name = w.tier && !w.label.toLowerCase().includes(w.tier.toLowerCase()) ? `${w.label} · ${w.tier}` : w.label;
  if (r.rolledOver) {
    return `<li class="lim-w"><div class="lim-top"><span>${esc(name)}</span></div>
      <div class="lim-sub"><span>Reset. Waiting for a new reading.</span></div></li>`;
  }
  const left = percentLeft(r.left);
  const out = r.left === 0;
  const level = out ? 'out' : r.pace ?? '';
  const note = out ? '<b class="lim-pace out"><i>✕</i> Limit reached</b>'
    : r.pace ? `<b class="lim-pace ${r.pace}" title="${PACE[r.pace].title}"><i>${PACE[r.pace].icon}</i> ${PACE[r.pace].label}</b>` : '';
  const timing = [
    r.resetsIn !== null && w.resets_at ? `Resets ${esc(resetTime(w.resets_at, now))} · in ${countdown(r.resetsIn)}` : '',
    r.timeLeft !== null ? `${Math.round(r.timeLeft)}% of time left` : '',
  ].filter(Boolean);
  return `<li class="lim-w">
    <div class="lim-top"><span>${esc(name)}</span><span class="lim-left"><b>${esc(left)}</b> left</span></div>
    <div class="lim-bar ${level}" role="meter" aria-label="${esc(name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(r.left)}" aria-valuetext="${esc(left)} left">
      <i style="width:${r.left}%"></i>${r.even !== null && !out ? `<u style="left:${r.even.toFixed(1)}%" title="What even use would have left by now"></u>` : ''}
    </div>
    <div class="lim-sub">${timing.map((t) => `<span>${t}</span>`).join('')}${note}</div>
  </li>`;
}

function accountHtml(a: LimitAccount, now: number): string {
  const service = serviceById(a.provider);
  const provider = NAMES[a.provider] ?? service.label;
  const stale = isStale(a, now);
  const age = ago(a.observed_at, now);
  const where = a.nodes.map((n) => n.name).join(', ');
  let body: string;
  if (a.state === 'signed_out') body = `<p class="lim-note">Signed out. Sign in again${where ? ` on ${esc(where)}` : ''} to see its limits.</p>`;
  else if (a.state === 'unavailable') body = `<p class="lim-note">${esc(provider)} did not return this account's limits.</p>`;
  else if (!a.windows.length) body = '<p class="lim-note">No limits reported for this account.</p>';
  else body = `<ul>${a.windows.map((w) => windowHtml(w, stale, now)).join('')}</ul>`;
  const resets = a.resets_available ? `<span class="lim-resets">↻ ${a.resets_available} saved reset${a.resets_available === 1 ? '' : 's'}</span>` : '';
  return `<section class="lim-acct" style="--k:${service.color}">
    <header>
      <span class="lim-tile" aria-hidden="true">${esc(service.glyph)}</span>
      <div><h3>${esc(provider)}${a.plan ? ` <small>${esc(a.plan.replace(/^[a-z]/, (c) => c.toUpperCase()))}</small>` : ''}</h3>${a.label ? `<p>${esc(a.label)}</p>` : ''}</div>
    </header>
    ${body}
    <footer>${resets}<span${stale ? ' class="stale"' : ''} title="${esc(where ? `Read on ${where}` : '')}">Checked ${age === 'now' ? 'just now' : `${age} ago`}</span></footer>
  </section>`;
}

export function limitsHtml(limits: Pick<Limits, 'accounts' | 'state' | 'error'>, now = Date.now()): string {
  const empty = (message: string) => `<p class="empty">${message}</p>`;
  const error = limits.error ? `<p class="empty" role="alert">Could not refresh limits: ${esc(limits.error)}</p>` : '';
  if (limits.state === 'loading') return error || empty('Loading limits…');
  if (limits.state === 'unavailable') return error + empty('This rostr server does not report limits yet.');
  if (limits.state === 'forbidden') return error + empty('You do not have access to limits.');
  if (!limits.accounts.length) return error + empty('No limits reported. They appear once a computer you have access to is set up to read them.');
  return error + limits.accounts.map((a) => accountHtml(a, now)).join('');
}
