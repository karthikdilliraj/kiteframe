// Component batch regression tests: actual app components + both theme
// manifests, SSR semantics, escaping, slots, and static export.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { exportApp } from '../framework/export.js';

const APP = path.join(import.meta.dir, '..', 'app');
// Headless Chromium is opt-in; form/tabs/dialog browser tests skip without it.
const browser = process.env.KITE_BROWSER;
const COMPONENT_NAMES = ['badge', 'alert', 'field', 'input', 'textarea', 'select', 'checkbox', 'radio-group', 'empty-state', 'pagination', 'disclosure', 'breadcrumbs', 'progress', 'tabs', 'dialog', 'table', 'skeleton'];

const makeApp = (files = {}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-components-'));
  cpSync(path.join(APP, 'components'), path.join(dir, 'components'), { recursive: true });
  cpSync(path.join(APP, 'themes'), path.join(dir, 'themes'), { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
};

const get = (router, p) => router.handle(new Request(`http://test.local${p}`));

const FIXTURE = {
  'pages/components.html': `
    <h1>Showcase</h1>
    <k-badge label="Beta &amp; &lt;b&gt;bold&lt;/b&gt;" tone="warning"></k-badge>
    <k-include name="badge" k-with="{ label: 'From include' }"></k-include>
    <k-alert title="Title &amp; &lt;b&gt;" message="Body &amp; &lt;script&gt;alert(1)&lt;/script&gt;" tone="warning"></k-alert>
    <k-alert message="Live &amp; &lt;b&gt;" live></k-alert>
    <form method="post" action="/signup">
      <k-field id="email" label="Email &amp; &lt;b&gt;" required
               help="Help &amp; &lt;b&gt;" error="Error &amp; &lt;b&gt;">
        <input id="email" name="email" type="email" aria-describedby="email-help email-error">
      </k-field>
      <button type="submit">Join</button>
    </form>
    <form method="get" action="/components">
      <k-field id="full-name" label="Full name &amp; &lt;b&gt;" required help="Help &amp; &lt;b&gt;" error="Error &amp; &lt;b&gt;">
        <k-input id="full-name" name="full-name" value="Ada &amp; &lt;b&gt;" required invalid
                 describedBy="full-name-help full-name-error"></k-input>
      </k-field>
      <k-input id="count" name="count" type="number" value="{0}" placeholder="Count &amp; &lt;b&gt;"></k-input>
      <k-field id="notes" label="Notes">
        <k-textarea id="notes" name="notes" rows="{4}" value="Line &amp; &lt;script&gt;alert(1)&lt;/script&gt;"
                    placeholder="Say &amp; &lt;b&gt;"></k-textarea>
      </k-field>
      <k-textarea id="default-rows" name="default-rows"></k-textarea>
      <k-select id="plan" name="plan" value="{0}"
                options="{ [{ label: 'Zero & <b>', value: 0 }, { label: 'Empty', value: '' }, { label: 'Off & <b>', value: 'off', disabled: true }] }"></k-select>
      <k-select id="empty-plan" name="empty-plan" value=""
                options="{ [{ label: 'Choose & <b>', value: '' }, { label: 'Something', value: 'x' }] }"></k-select>
      <k-select id="unset-plan" name="unset-plan"
                options="{ [{ label: 'First', value: 'first' }, { label: 'Second', value: 'second' }] }"></k-select>
      <k-input id="locked" name="locked" value="Locked" disabled></k-input>
      <k-checkbox id="digest" name="digest" value="weekly & <b>" label="Weekly & <b>" checked></k-checkbox>
      <k-checkbox id="security" name="security" value="alerts" label="Security alerts"></k-checkbox>
      <k-checkbox id="on-box" name="on-box" label="Default checkbox"></k-checkbox>
      <k-radio-group name="plan-choice" legend="Plan & <b>" value="pro" required
                     options="{ [{ label: 'Free & <b>', value: 'free' }, { label: 'Pro', value: 'pro' }, { label: 'Off & <b>', value: 'off', disabled: true }] }"></k-radio-group>
      <k-radio-group name="zero-choice" legend="Zero and empty" value="{0}"
                     options="{ [{ label: 'Zero', value: 0 }, { label: 'Empty', value: '' }] }"></k-radio-group>
      <button type="submit">Submit</button>
    </form>
    <k-empty-state title="Empty &amp; &lt;b&gt;" message="Message &amp; &lt;b&gt;">
      <a href="/items?sort=a&amp;b=2">Browse &amp; go</a>
    </k-empty-state>
    <k-pagination k-with="pager"></k-pagination>
    <k-pagination k-with="firstPager"></k-pagination>
    <k-pagination k-with="lastPager"></k-pagination>
    <k-disclosure title="Open &amp; &lt;b&gt;" open>
      <p k-text="bodyText"></p>
    </k-disclosure>
    <k-disclosure title="Closed">
      <p>hidden until opened</p>
    </k-disclosure>
    <k-breadcrumbs k-with="crumbs"></k-breadcrumbs>
    <k-progress label="Upload &amp; &lt;b&gt;" value="{42}"></k-progress>
    <k-progress label="Checks &amp; &lt;b&gt;" k-with="{ value: 3, max: 5, valueText: '3 of 5 & <b>' }"></k-progress>
    <k-progress label="Indexing &amp; &lt;b&gt;"></k-progress>
    <k-tabs id="demo-tabs" label="Settings &amp; &lt;b&gt;">
      <section><h2>Profile &amp; &lt;b&gt;</h2><p>First panel</p></section>
      <section data-k-tab-label="Alerts"><h2>Notifications</h2><p>Second panel</p></section>
    </k-tabs>
    <k-dialog id="demo-dialog" title="Delete &amp; &lt;b&gt;" trigger="Open &amp; &lt;b&gt;">
      <p>Dialog &amp; &lt;b&gt; content</p>
      <a href="/items?a=1&amp;b=2">Related</a>
    </k-dialog>
    <k-table caption="Revenue &amp; &lt;b&gt;" label="Revenue &amp; &lt;b&gt; — scrollable">
      <thead>
        <tr><th scope="col">Region &amp; &lt;b&gt;</th><th scope="col">Q1</th></tr>
      </thead>
      <tbody>
        <tr k-for="row in tableRows">
          <th scope="row" k-text="row.region"></th>
          <td k-text="row.q1"></td>
        </tr>
      </tbody>
      <tfoot>
        <tr><th scope="row">Total</th><td k-text="tableTotal"></td></tr>
      </tfoot>
    </k-table>
    <k-table caption="Caption as label">
      <tbody><tr><td>One row</td></tr></tbody>
    </k-table>
    <k-skeleton shape="text" size="sm" width="45%"></k-skeleton>
    <k-skeleton shape="block" size="lg"></k-skeleton>
    <k-skeleton shape="circle"></k-skeleton>
    <k-skeleton></k-skeleton>
    <k-skeleton k-with="{ width: '3rem', height: '1rem' }"></k-skeleton>
    <k-card title="Card &amp; &lt;b&gt;" body="Body &amp; &lt;b&gt;">
      <k-table caption="Slotted &amp; &lt;b&gt;">
        <thead><tr><th scope="col">Team</th></tr></thead>
        <tbody><tr><th scope="row" k-text="cardRow"></th></tr></tbody>
      </k-table>
      <k-skeleton shape="text"></k-skeleton>
    </k-card>
    <script type="module" src="/components/tabs/tabs.js"></script>
    <script type="module" src="/components/dialog/dialog.js"></script>
  `,
  'pages/components.loader.js': `
    export const loader = () => ({
      title: 'Components',
      bodyText: 'Slot & <b>escaped</b>',
      cardRow: 'Card row & <b>',
      tableRows: [{ region: 'North & <b>', q1: '<script>alert(1)</script>' }],
      tableTotal: '42 & <b>',
      crumbs: {
        label: 'Trail & <x>',
        items: [
          { label: 'Home & <b>', url: '/?a=1&b=2' },
          { label: 'Items & <b>', url: '/items?page=1&sort=a' },
          { label: 'Here & <b>', current: true },
        ],
      },
      pager: {
        label: 'Pages & <x>',
        prevUrl: '/items?page=1&sort=a',
        nextUrl: '/items?page=3',
        prevLabel: 'Back & <b>',
        nextLabel: 'Forward',
        pages: [
          { label: '1 & <b>', url: '/items?page=1&sort=a' },
          { label: '2', url: '/items?page=2', current: true },
          { label: '3', url: '/items?page=3' },
        ],
      },
      firstPager: {
        nextUrl: '/items?page=2',
        pages: [{ label: '1', url: '/items?page=1', current: true }, { label: '2', url: '/items?page=2' }],
      },
      lastPager: {
        prevUrl: '/items?page=1',
        pages: [{ label: '1', url: '/items?page=1' }, { label: '2', url: '/items?page=2', current: true }],
      },
    });
  `,
};

test('badge, alert, field, empty state, pagination and disclosure render SSR semantics', async () => {
  const dir = makeApp(FIXTURE);
  const router = await createRouter({ root: dir });
  try {
    const html = await (await get(router, '/components')).text();
    const body = html;

    // k-badge: compact label, documented tone hook, escaped text.
    assert.match(body, /<span class="k-badge" data-tone="warning"><span>Beta &amp; &lt;b&gt;bold&lt;\/b&gt;<\/span><\/span>/);
    assert.match(body, /<span class="k-badge" data-tone="neutral"><span>From include<\/span><\/span>/, 'k-include form works too');

    // k-alert: static alerts are NOT live regions; only the explicit opt-in is.
    assert.equal((body.match(/role="alert"/g) ?? []).length, 1, 'one opt-in live alert');
    assert.match(body, /<div class="k-alert" data-tone="warning">/);
    assert.match(body, /<h3 class="k-alert-title">Title &amp; &lt;b&gt;<\/h3>/);
    assert.match(body, /<p class="k-alert-message">Body &amp; &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/p>/);
    assert.match(body, /<div class="k-alert" data-tone="neutral" role="alert" aria-atomic="true">\s*<p class="k-alert-message">Live &amp; &lt;b&gt;<\/p>/);
    assert.ok(!body.includes('<h3 class="k-alert-title">Components</h3>'), 'missing optional title does not read page data');
    assert.ok(!body.includes('aria-live'), 'role alert is the single live-region opt-in');

    // k-field: label/help/error IDs + a slot control whose native wiring and
    // surrounding form are preserved.
    assert.match(body, /<form method="post" action="\/signup">/);
    assert.match(body, /<label class="k-field-label" for="email">/);
    assert.match(body, /<p class="k-field-help" id="email-help"><span>Help &amp; &lt;b&gt;<\/span><\/p>/);
    assert.match(body, /<p class="k-field-error" id="email-error">/);
    assert.match(body, /<input id="email" name="email" type="email" aria-describedby="email-help email-error">/);
    assert.match(body, /<span class="k-field-required" aria-hidden="true">\*<\/span>/);

    // k-empty-state: heading/message + optional action slot.
    assert.match(body, /<h2 class="k-empty-state-title">Empty &amp; &lt;b&gt;<\/h2>/);
    assert.match(body, /<p class="k-empty-state-message">Message &amp; &lt;b&gt;<\/p>/);
    assert.match(body, /<div class="k-empty-state-actions">\s*<a href="\/items\?sort=a&amp;b=2">Browse &amp; go<\/a>\s*<\/div>/);

    // k-pagination: caller URLs, escaped labels, prev/next, aria-current and edges.
    const pager = body.slice(body.indexOf('aria-label="Pages &amp; &lt;x&gt;"'), body.indexOf('</nav>', body.indexOf('aria-label="Pages &amp; &lt;x&gt;"')));
    assert.match(pager, /<a class="k-pagination-link k-pagination-prev" rel="prev" href="\/items\?page=1&amp;sort=a">/);
    assert.match(pager, /<a class="k-pagination-link k-pagination-next" rel="next" href="\/items\?page=3">/);
    assert.match(pager, /<a class="k-pagination-link k-pagination-page" href="\/items\?page=1&amp;sort=a">1 &amp; &lt;b&gt;<\/a>/, 'page label escaped (link text)');
    assert.match(pager, /aria-current="page">2<\/span>/, 'current page is a span');
    assert.ok(!pager.includes('href="/items?page=2"'), 'current page is not a self-link');
    assert.equal((body.match(/class="k-pagination-edge k-pagination-prev"/g) ?? []).length, 1, 'first-page previous edge');
    assert.equal((body.match(/class="k-pagination-edge k-pagination-next"/g) ?? []).length, 1, 'last-page next edge');

    // k-disclosure: native details/summary, optional initial open, escaped title+slot.
    assert.match(body, /<details class="k-disclosure" open>\s*<summary class="k-disclosure-summary"><span>Open &amp; &lt;b&gt;<\/span><\/summary>/);
    assert.match(body, /<div class="k-disclosure-body">\s*<p>Slot &amp; &lt;b&gt;escaped&lt;\/b&gt;<\/p>\s*<\/div>/);
    assert.match(body, /<details class="k-disclosure">\s*<summary class="k-disclosure-summary"><span>Closed<\/span><\/summary>/);

    // k-breadcrumbs: labeled nav + ordered list + caller links + current label.
    assert.match(body, /<nav class="k-breadcrumbs" aria-label="Trail &amp; &lt;x&gt;">\s*<ol class="k-breadcrumbs-list">/);
    assert.match(body, /<a class="k-breadcrumbs-link" href="\/\?a=1&amp;b=2">Home &amp; &lt;b&gt;<\/a>/);
    assert.match(body, /<a class="k-breadcrumbs-link" href="\/items\?page=1&amp;sort=a">Items &amp; &lt;b&gt;<\/a>/);
    assert.match(body, /<span class="k-breadcrumbs-current" aria-current="page">Here &amp; &lt;b&gt;<\/span>/);
    assert.equal((body.match(/class="k-breadcrumbs-current"/g) ?? []).length, 1, 'one current crumb');

    // k-progress: native progress, readable label, determinate + indeterminate.
    assert.match(body, /<div class="k-progress" data-state="determinate">\s*<label class="k-progress-label">/);
    assert.match(body, /<span class="k-progress-text">Upload &amp; &lt;b&gt;<\/span>/);
    assert.match(body, /<span class="k-progress-value">42%<\/span>/);
    assert.match(body, /<progress class="k-progress-bar" max="100" value="42">/);
    assert.match(body, /<progress class="k-progress-bar" max="5" value="3" aria-valuetext="3 of 5 &amp; &lt;b&gt;">/);
    assert.match(body, /<span class="k-progress-value">3 of 5 &amp; &lt;b&gt;<\/span>/);
    assert.match(body, /<div class="k-progress" data-state="indeterminate">/);
    assert.match(body, /<progress class="k-progress-bar" max="100">/, 'indeterminate omits the value attribute');

    // k-tabs: SSR panels are ordinary readable sections in document order;
    // no tablist/active state exists until the included module runs.
    assert.match(body, /<div class="k-tabs" data-k-tabs id="demo-tabs" data-k-tabs-label="Settings &amp; &lt;b&gt;">/);
    assert.match(body, /<div class="k-tabs-panels">\s*<section><h2>Profile &amp; &lt;b&gt;<\/h2><p>First panel<\/p><\/section>/);
    assert.match(body, /<section data-k-tab-label="Alerts"><h2>Notifications<\/h2><p>Second panel<\/p><\/section>/);
    assert.ok(body.indexOf('Profile &amp; &lt;b&gt;') < body.indexOf('Notifications'), 'panels keep document order');
    assert.ok(!body.includes('role="tablist"'), 'SSR has no tablist before enhancement');

    // k-dialog: open native dialog fallback, accessible name, trigger + close.
    assert.match(body, /<div class="k-dialog" data-k-dialog>/);
    assert.match(body, /<button class="k-dialog-trigger" type="button" data-k-dialog-open aria-haspopup="dialog" aria-controls="demo-dialog">Open &amp; &lt;b&gt;<\/button>/);
    assert.match(body, /<dialog class="k-dialog-panel" open id="demo-dialog" aria-labelledby="demo-dialog-title">/);
    assert.match(body, /<h2 class="k-dialog-title" id="demo-dialog-title">Delete &amp; &lt;b&gt;<\/h2>/);
    assert.match(body, /<button class="k-dialog-close" type="button" data-k-dialog-close aria-label="Close dialog">/);
    assert.match(body, /<div class="k-dialog-body">\s*<p>Dialog &amp; &lt;b&gt; content<\/p>\s*<a href="\/items\?a=1&amp;b=2">Related<\/a>/);
  } finally {
    await router.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('form components render native SSR markup, initial values and escaping', async () => {
  const dir = makeApp(FIXTURE);
  const router = await createRouter({ root: dir });
  try {
    const body = await (await get(router, '/components')).text();

    // k-input composes in k-field: field label/help/error IDs stay, the control
    // carries the caller's description IDs and native state attributes.
    assert.match(body, /<label class="k-field-label" for="full-name">/);
    assert.match(body, /<p class="k-field-help" id="full-name-help"><span>Help &amp; &lt;b&gt;<\/span><\/p>/);
    assert.match(body, /<p class="k-field-error" id="full-name-error">/);
    assert.match(body, /<input class="k-input" id="full-name" name="full-name" type="text" value="Ada &amp; &lt;b&gt;" required aria-invalid="true" aria-describedby="full-name-help full-name-error">/);

    // type default + numeric zero value + escaped placeholder.
    assert.match(body, /<input class="k-input" id="count" name="count" type="number" value="0" placeholder="Count &amp; &lt;b&gt;">/);

    // disabled is the only boolean state on this control; required stays absent.
    assert.match(body, /<input class="k-input" id="locked" name="locked" type="text" value="Locked" disabled>/);
    assert.ok(!body.includes('id="locked" name="locked" type="text" value="Locked" required'), 'disabled input is not required');

    // k-textarea: SSR rows default override, escaped placeholder and escaped body.
    assert.match(body, /<textarea class="k-textarea" id="notes" name="notes" rows="4" placeholder="Say &amp; &lt;b&gt;">Line &amp; &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/textarea>/);
    assert.match(body, /<textarea class="k-textarea" id="default-rows" name="default-rows" rows="3"><\/textarea>/, 'rows default to 3');

    // k-select: initial value 0 selects exactly one option, escaped labels,
    // empty option values and disabled options keep native semantics.
    const planStart = body.indexOf('<select class="k-select" id="plan"');
    const planEnd = body.indexOf('</select>', planStart);
    const plan = body.slice(planStart, planEnd);
    assert.match(plan, /<option value="0" selected>Zero &amp; &lt;b&gt;<\/option>/);
    assert.match(plan, /<option value>Empty<\/option>/);
    assert.match(plan, /<option value="off" disabled>Off &amp; &lt;b&gt;<\/option>/);
    assert.equal((plan.match(/ selected/g) ?? []).length, 1, 'zero selects one option');

    // A value of "" selects the empty option, while an omitted value leaves
    // the browser's first-option default in place.
    assert.match(body, /<option value selected>Choose &amp; &lt;b&gt;<\/option>/);
    const unsetStart = body.indexOf('<select class="k-select" id="unset-plan"');
    const unset = body.slice(unsetStart, body.indexOf('</select>', unsetStart));
    assert.ok(!unset.includes('selected'), 'omitted select value has no SSR selection');

    // k-checkbox: native checkbox, explicit value, checked only when supplied.
    assert.match(body, /<label class="k-checkbox" for="digest">\s*<input class="k-checkbox-input" type="checkbox" id="digest" name="digest" value="weekly &amp; &lt;b&gt;" checked>\s*<span class="k-checkbox-label">Weekly &amp; &lt;b&gt;<\/span>\s*<\/label>/);
    assert.match(body, /<label class="k-checkbox" for="security">\s*<input class="k-checkbox-input" type="checkbox" id="security" name="security" value="alerts">\s*<span class="k-checkbox-label">Security alerts<\/span>\s*<\/label>/);
    assert.match(body, /<label class="k-checkbox" for="on-box">\s*<input class="k-checkbox-input" type="checkbox" id="on-box" name="on-box" value="on">\s*<span class="k-checkbox-label">Default checkbox<\/span>\s*<\/label>/, 'checkbox value defaults to "on"');

    // k-radio-group: fieldset/legend, shared name, stable unique IDs, one
    // checked option by value, disabled option, native required validation.
    assert.match(body, /<fieldset class="k-radio-group">\s*<legend class="k-radio-group-legend">Plan &amp; &lt;b&gt;<\/legend>/);
    assert.match(body, /<label class="k-radio" for="plan-choice-0">\s*<input class="k-radio-input" type="radio" id="plan-choice-0" name="plan-choice" value="free" required>/);
    assert.match(body, /<label class="k-radio" for="plan-choice-1">\s*<input class="k-radio-input" type="radio" id="plan-choice-1" name="plan-choice" value="pro" checked required>/);
    assert.match(body, /<label class="k-radio" for="plan-choice-2">\s*<input class="k-radio-input" type="radio" id="plan-choice-2" name="plan-choice" value="off" disabled required>/);
    const choiceStart = body.indexOf('name="plan-choice"');
    const choiceEnd = body.indexOf('</fieldset>', choiceStart);
    const choice = body.slice(choiceStart, choiceEnd);
    assert.equal((choice.match(/name="plan-choice"/g) ?? []).length, 3, 'all radios share name');
    assert.equal((choice.match(/ checked/g) ?? []).length, 1, 'exactly one radio is selected');
    const radioIds = [...body.matchAll(/id="(plan-choice-[^"]+)"/g)].map((match) => match[1]);
    assert.equal(radioIds.length, 3, 'one radio per option');
    assert.equal(new Set(radioIds).size, 3, 'radio ids are unique');

    // Numeric 0 selects the first radio; its sibling uses an empty value.
    assert.match(body, /<input class="k-radio-input" type="radio" id="zero-choice-0" name="zero-choice" value="0" checked>/);
    assert.match(body, /<input class="k-radio-input" type="radio" id="zero-choice-1" name="zero-choice" value>/);
    assert.ok(!body.slice(body.indexOf('name="zero-choice"'), body.indexOf('</fieldset>', body.indexOf('name="zero-choice"'))).includes(' checked required'), 'zero group has no required radios');
  } finally {
    await router.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('table renders a native table, escaped caption and caller-owned sections', async () => {
  const dir = makeApp(FIXTURE);
  const router = await createRouter({ root: dir });
  try {
    const body = await (await get(router, '/components')).text();
    const start = body.indexOf('<div class="k-table-scroll"');
    const end = body.indexOf('</table>', start) + '</table>'.length;
    const table = body.slice(start, end);

    // Focusable horizontal scroll region with a caller-meaningful label.
    assert.match(table, /class="k-table-scroll"/);
    assert.match(table, /role="region"/);
    assert.match(table, /tabindex="0"/);
    assert.match(table, /aria-label="Revenue &amp; &lt;b&gt; — scrollable"/);

    // Native table + escaped component-owned caption, then the untouched
    // caller sections in their authored order.
    assert.match(table, /<table class="k-table">\s*<caption class="k-table-caption">Revenue &amp; &lt;b&gt;<\/caption>/);
    const caption = table.indexOf('<caption');
    const thead = table.indexOf('<thead>');
    const tbody = table.indexOf('<tbody>');
    const tfoot = table.indexOf('<tfoot>');
    assert.ok(caption > 0 && caption < thead && thead < tbody && tbody < tfoot, 'sections keep order');

    // Author-provided scope stays on both column and row headers; slot text
    // is rendered/escaped in the page scope.
    assert.match(table, /<th scope="col">Region &amp; &lt;b&gt;<\/th>/);
    assert.match(table, /<th scope="row">North &amp; &lt;b&gt;<\/th>/);
    assert.match(table, /<td>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/td>/);
    assert.match(table, /<tfoot>\s*<tr><th scope="row">Total<\/th><td>42 &amp; &lt;b&gt;<\/td><\/tr>\s*<\/tfoot>/);
    assert.ok(!table.includes('<k-table'), 'component tag fully replaced');
    assert.ok(!table.includes('k-slot'), 'slot splice leaves no directive');
    assert.ok(!/<\w+[^>]*\sk-/.test(table), 'no directive attributes leak');

    // Without an explicit label, the scroll region is named by the caption.
    assert.match(body, /<div class="k-table-scroll"[^>]*aria-label="Caption as label"/);
  } finally {
    await router.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('skeleton stays decorative with documented shapes, sizes and no live semantics', async () => {
  const dir = makeApp(FIXTURE);
  const router = await createRouter({ root: dir });
  try {
    const body = await (await get(router, '/components')).text();
    assert.match(body, /<div class="k-skeleton" aria-hidden="true" data-shape="text" data-size="sm" style="width:45%;"><\/div>/);
    assert.match(body, /<div class="k-skeleton" aria-hidden="true" data-shape="block" data-size="lg"><\/div>/);
    assert.match(body, /<div class="k-skeleton" aria-hidden="true" data-shape="circle" data-size="md"><\/div>/);
    assert.match(body, /<div class="k-skeleton" aria-hidden="true" data-shape="text" data-size="md"><\/div>/, 'defaults to text/md');
    assert.match(body, /<div class="k-skeleton" aria-hidden="true" data-shape="text" data-size="md" style="width:3rem;height:1rem;"><\/div>/);

    const skeletons = body.match(/<div class="k-skeleton"[^>]*><\/div>/g) ?? [];
    assert.ok(skeletons.length >= 5, 'every call renders a placeholder');
    for (const skeleton of skeletons) {
      assert.ok(!/aria-live|role="status"|role="alert"/.test(skeleton), 'no announcement semantics');
      assert.ok(!/tabindex|<a |<button|<input/.test(skeleton), 'no focusable content');
    }
    assert.ok(!body.includes('aria-live'), 'the showcase has no live skeleton region');
  } finally {
    await router.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('k-card keeps its props and composes table + skeleton in the page scope', async () => {
  const dir = makeApp(FIXTURE);
  const router = await createRouter({ root: dir });
  try {
    const body = await (await get(router, '/components')).text();
    const start = body.indexOf('<section class="k-card">');
    const card = body.slice(start, body.indexOf('</section>', start));
    assert.match(card, /<h3>Card &amp; &lt;b&gt;<\/h3>/);
    assert.match(card, /<p>Body &amp; &lt;b&gt;<\/p>/);
    // Slot content is rendered by the page (loader scope) and then slotted in.
    assert.match(card, /<div>\s*<div class="k-table-scroll"/);
    assert.match(card, /<caption class="k-table-caption">Slotted &amp; &lt;b&gt;<\/caption>/);
    assert.match(card, /<th scope="row">Card row &amp; &lt;b&gt;<\/th>/);
    assert.match(card, /<div class="k-skeleton" aria-hidden="true"/);
  } finally {
    await router.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('both app themes register the batch and switch component CSS + copy', async () => {
  const dir = makeApp(FIXTURE);
  const router = await createRouter({ root: dir });
  try {
    const light = await (await get(router, '/components')).text();
    const dark = await (await get(router, '/components?theme=dark')).text();
    for (const name of COMPONENT_NAMES) {
      const href = `href="/components/${name}/${name}.css"`;
      assert.ok(light.includes(href), `default theme links ${name}.css`);
      assert.ok(dark.includes(href), `dark theme links ${name}.css`);
    }
    assert.match(light, /<span class="badge">\/default<\/span>/);
    assert.match(dark, /<span class="badge">\/dark<\/span>/);
    assert.ok(light.includes('<a href="/components">Components</a>'), 'demo nav exposes the showcase');
    assert.ok(dark.includes('<a href="/components">Components</a>'), 'dark demo nav exposes the showcase');
    assert.ok(dark.includes('<details class="k-disclosure" open>'), 'same SSR semantics in the dark theme');
  } finally {
    await router.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('static export emits the components page and component css assets', async () => {
  const dir = makeApp(FIXTURE);
  try {
    const report = await exportApp({ root: dir });
    assert.ok(report.pages.includes('components.html'), 'page exported');
    const out = readFileSync(path.join(report.out, 'components.html'), 'utf8');
    assert.match(out, /aria-current="page">2<\/span>/);
    assert.match(out, /<details class="k-disclosure" open>/);
    assert.match(out, /<p class="k-field-help" id="email-help">/); // both IDs remain
    assert.match(out, /<p class="k-field-error" id="email-error">/);
    assert.match(out, /<caption class="k-table-caption">Revenue &amp; &lt;b&gt;<\/caption>/);
    assert.match(out, /<table class="k-table">/);
    assert.match(out, /<div class="k-skeleton" aria-hidden="true" data-shape="block"/);
    for (const name of COMPONENT_NAMES) {
      assert.ok(existsSync(path.join(report.out, 'components', name, `${name}.css`)), `${name}.css copied`);
    }
    // Enhanced components keep their explicit module references; export bundles
    // the modules rather than dropping them.
    assert.match(out, /<script type="module" src="\/components\/tabs\/tabs.js"><\/script>/);
    assert.match(out, /<script type="module" src="\/components\/dialog\/dialog.js"><\/script>/);
    assert.ok(existsSync(path.join(report.out, 'components', 'tabs', 'tabs.js')), 'tabs module exported');
    assert.ok(existsSync(path.join(report.out, 'components', 'dialog', 'dialog.js')), 'dialog module exported');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(!browser)('form controls submit native FormData in headless Chromium', async () => {
  const dir = makeApp({
    'themes/default/index.js': 'export default { layout: "layout.html", components: ["field", "input", "textarea", "select", "checkbox", "radio-group"] };',
    'themes/default/layout.html': '<!doctype html><html><head><meta charset="utf-8"></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': `
      <form id="demo-form" method="get" action="/site/echo">
        <k-field id="name-field" label="Name">
          <k-input id="name-field" name="name" value="Ada"></k-input>
        </k-field>
        <k-field id="notes-field" label="Notes">
          <k-textarea id="notes-field" name="notes" value="Line one"></k-textarea>
        </k-field>
        <k-select id="plan" name="plan" value="{0}"
                  options="{ [{ label: 'Zero', value: 0 }, { label: 'One', value: 1 }] }"></k-select>
        <k-checkbox id="digest" name="digest" value="weekly" label="Digest" checked></k-checkbox>
        <k-checkbox id="alerts" name="alerts" value="security" label="Alerts"></k-checkbox>
        <k-checkbox id="locked-opt" name="locked-opt" value="yes" label="Locked option" checked disabled></k-checkbox>
        <k-input id="locked" name="locked" value="no" disabled></k-input>
        <k-radio-group name="tier" legend="Tier" value="pro" required
                       options="{ [{ label: 'Free', value: 'free' }, { label: 'Pro', value: 'pro' }] }"></k-radio-group>
        <button type="submit">Submit</button>
      </form>
      <script type="module">
        await new Promise((resolve) => setTimeout(resolve, 0));
        const form = document.getElementById('demo-form');
        const fd = new FormData(form);
        const entries = [...fd.entries()].map(([key, value]) => key + '=' + value).join('|');
        const radios = [...form.querySelectorAll('input[name="tier"]')];
        const checks = [
          form.checkValidity() ? 'valid' : 'invalid',
          fd.has('alerts') ? 'alerts' : 'no-alerts',
          fd.has('locked') ? 'locked' : 'no-locked',
          fd.has('locked-opt') ? 'locked-opt' : 'no-locked-opt',
          radios.length === 2 && radios.every((radio) => radio.required) ? 'required-radios' : 'bad-required',
          radios.filter((radio) => radio.checked).length === 1 ? 'one-checked' : 'bad-checked',
        ].join(':');
        document.body.dataset.result = entries + '#' + checks;
      </script>
    `,
  });
  let server;
  try {
    const report = await exportApp({ root: dir, base: '/site' });
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        if (!pathname.startsWith('/site/')) return new Response('Not found', { status: 404 });
        const file = Bun.file(path.join(report.out, pathname.slice('/site/'.length) || 'index.html'));
        return (await file.exists()) ? new Response(file) : new Response('Not found', { status: 404 });
      },
    });
    const child = Bun.spawn([
      browser, '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
      '--user-data-dir=' + path.join(dir, 'browser-profile'), '--virtual-time-budget=5000',
      '--dump-dom', `http://127.0.0.1:${server.port}/site/`,
    ], { stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(20_000) });
    const [html, errors, status] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
    assert.equal(status, 0, errors);
    const result = html.match(/data-result="([^"]+)"/)?.[1];
    assert.equal(result,
      'name=Ada|notes=Line one|plan=0|digest=weekly|tier=pro#valid:no-alerts:no-locked:no-locked-opt:required-radios:one-checked',
      [errors, html].join('\n'));
  } finally {
    await server?.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

// Headless Chromium regression tests for the enhanced components. Run with
//   KITE_BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" bun test
// The driver is a page module so it runs after the explicitly included enhancers.
test.skipIf(!browser)('enhanced tabs and dialog work in headless Chromium', async () => {
  const dir = makeApp({
    'themes/default/index.js': 'export default { layout: "layout.html", components: ["tabs", "dialog"] };',
    'themes/default/layout.html': '<!doctype html><html><head><meta charset="utf-8"></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': `
      <k-tabs id="demo-tabs" label="Demo tabs">
        <section><h2>One</h2><p>one</p></section>
        <section><h2>Two</h2><p>two</p></section>
        <section><h2>Three</h2><p>three</p></section>
      </k-tabs>
      <k-tabs id="demo-tabs-2" label="Second tabs">
        <section><h2>Alpha</h2><p>alpha</p></section>
        <section><h2>Beta</h2><p>beta</p></section>
      </k-tabs>
      <k-dialog id="demo-dialog" title="Demo dialog" trigger="Open dialog">
        <p>Dialog body</p>
      </k-dialog>
      <script type="module" src="/components/tabs/tabs.js"></script>
      <script type="module" src="/components/dialog/dialog.js"></script>
      <script type="module">
        await new Promise((resolve) => setTimeout(resolve, 0)); // let SSR dialog.close() settle
        const roots = [...document.querySelectorAll('[data-k-tabs]')];
        const tabsOf = (root) => [...root.querySelectorAll('[role="tab"]')];
        const panelsOf = (root) => [...root.querySelectorAll('[role="tabpanel"]')];
        const selected = (root) => tabsOf(root).map((t) => t.getAttribute('aria-selected') === 'true' ? '1' : '0').join('');
        const results = [];
        const tabs = tabsOf(roots[0]);
        const panels = panelsOf(roots[0]);
        const tabIds = tabs.map((tab) => tab.id);
        const panelIds = panels.map((panel) => panel.id);
        results.push('init:' + selected(roots[0]) + ':' + panels.filter((p) => !p.hidden).length);
        results.push('ids:' + ([...tabIds, ...panelIds].every(Boolean) && new Set([...tabIds, ...panelIds]).size === tabIds.length + panelIds.length ? 'unique' : 'bad'));
        tabs[1].click();
        results.push('click:' + selected(roots[0]) + ':' + panels.map((p) => p.hidden ? 'h' : 'v').join(''));
        panels[1].focus();
        results.push('panel:' + (panels[1].tabIndex === 0 && document.activeElement === panels[1] ? 'focusable' : 'lost'));
        tabs[0].focus();
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        results.push('right:' + selected(roots[0]) + ':' + (document.activeElement === tabs[1] ? 'focus2' : 'focus?'));
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        results.push('end:' + selected(roots[0]) + ':' + (document.activeElement === tabs[2] ? 'focus3' : 'focus?'));
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        results.push('home:' + selected(roots[0]) + ':' + (document.activeElement === tabs[0] ? 'focus1' : 'focus?'));
        results.push('stable:' + (tabs.every((tab, i) => tab.id === tabIds[i]) && panels.every((panel, i) => panel.id === panelIds[i]) ? 'yes' : 'no'));
        const second = tabsOf(roots[1]);
        second[1].click();
        results.push('second:' + selected(roots[1]) + ':' + selected(roots[0]));

        const dialog = document.querySelector('dialog.k-dialog-panel');
        const trigger = document.querySelector('[data-k-dialog-open]');
        results.push('before:' + (dialog.open ? 'open' : 'closed'));
        trigger.focus();
        trigger.click();
        results.push('modal:' + (dialog.open ? 'open' : 'closed') + ':' + (dialog.matches(':modal') ? 'modal' : 'inline'));
        document.querySelector('[data-k-dialog-close]').click();
        await new Promise((resolve) => setTimeout(resolve, 0));
        results.push('after:' + (dialog.open ? 'open' : 'closed') + ':' + (document.activeElement === trigger ? 'returned' : 'lost'));
        document.body.dataset.result = results.join('|');
      </script>
    `,
  });
  let server;
  try {
    const report = await exportApp({ root: dir, base: '/site' });
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        if (!pathname.startsWith('/site/')) return new Response('Not found', { status: 404 });
        const file = Bun.file(path.join(report.out, pathname.slice('/site/'.length) || 'index.html'));
        return (await file.exists()) ? new Response(file) : new Response('Not found', { status: 404 });
      },
    });
    const child = Bun.spawn([
      browser, '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--enable-logging=stderr',
      '--user-data-dir=' + path.join(dir, 'browser-profile'), '--virtual-time-budget=5000',
      '--dump-dom', `http://127.0.0.1:${server.port}/site/`,
    ], { stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(20_000) });
    const [html, errors, status] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
    assert.equal(status, 0, errors);
    const result = html.match(/data-result="([^"]+)"/)?.[1];
    assert.equal(result,
      'init:100:1|ids:unique|click:010:hvh|panel:focusable|right:010:focus2|end:001:focus3|home:100:focus1|stable:yes'
      + '|second:01:100|before:closed|modal:open:modal|after:closed:returned',
      [errors, html].join('\n'));
  } finally {
    await server?.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
