import type { CopyStatus } from '../domain/catalogue.ts';
import { html, join, type Safe } from './html.ts';

export interface FieldOpts {
  type?: string;
  value?: string | number | null;
  required?: boolean;
  hint?: string;
  autocomplete?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  pattern?: string;
  inputmode?: string;
  autofocus?: boolean;
  extra?: Safe;
}

export const field = (label: string, name: string, o: FieldOpts = {}): Safe =>
  html` <div class="field">
    <label for="f-${name}"
      >${label}${o.required ? html` <span aria-hidden="true">*</span>` : ''}</label
    >
    <input
      id="f-${name}"
      name="${name}"
      type="${o.type ?? 'text'}"
      value="${o.value ?? ''}"
      ${o.required ? 'required' : ''}
      ${o.autofocus ? 'autofocus' : ''}
      ${o.autocomplete ? html`autocomplete="${o.autocomplete}"` : ''}
      ${o.placeholder ? html`placeholder="${o.placeholder}"` : ''}
      ${o.min !== undefined ? html`min="${o.min}"` : ''}
      ${o.max !== undefined ? html`max="${o.max}"` : ''}
      ${o.pattern ? html`pattern="${o.pattern}"` : ''}
      ${o.inputmode ? html`inputmode="${o.inputmode}"` : ''}
      ${o.hint ? html`aria-describedby="h-${name}"` : ''}
    />
    ${o.hint ? html`<div class="hint" id="h-${name}">${o.hint}</div>` : ''} ${o.extra ?? ''}
  </div>`;

export const selectField = (
  label: string,
  name: string,
  options: [string, string][],
  value: string,
  hint?: string,
): Safe =>
  html` <div class="field">
    <label for="f-${name}">${label}</label>
    <select id="f-${name}" name="${name}">
      ${join(options.map(([v, l]) => html`<option value="${v}" ${v === value ? 'selected' : ''}>${l}</option>`))}
    </select>
    ${hint ? html`<div class="hint">${hint}</div>` : ''}
  </div>`;

export const textArea = (label: string, name: string, value: string, hint?: string): Safe =>
  html` <div class="field">
    <label for="f-${name}">${label}</label>
    <textarea id="f-${name}" name="${name}">${value}</textarea>
    ${hint ? html`<div class="hint">${hint}</div>` : ''}
  </div>`;

const STATUS: Record<CopyStatus, [string, string]> = {
  available: ['ok', 'On the shelf'],
  on_loan: ['info', 'On loan'],
  on_hold: ['warn', 'On hold shelf'],
  lost: ['bad', 'Lost'],
  withdrawn: ['', 'Withdrawn'],
};

export const copyStatusPill = (s: CopyStatus): Safe =>
  html`<span class="pill ${STATUS[s][0]}">${STATUS[s][1]}</span>`;

export const availability = (available: number, copies: number): Safe =>
  copies === 0
    ? html`<span class="muted">No copies</span>`
    : html`<span class="avail ${available === 0 ? 'none' : ''}"
        >${available} of ${copies} in</span
      >`;
