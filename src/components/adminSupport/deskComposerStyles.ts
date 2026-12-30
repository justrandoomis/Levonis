/**
 * Loaded with the private support desk and mounted only while a thread is open,
 * like the shared conversation's CHAT_CSS. The pane itself is portalled on mobile.
 */
export const DESK_COMPOSER_CSS = `
.adm-sup-thread [data-desk-composer] {
  display: flex; flex-direction: column; flex: 0 1 auto; min-block-size: 0;
  padding: 2px 10px 8px; background: var(--color-surface-raised); border-block-start: 1px solid var(--adm-line);
}
.adm-full .adm-sup-pane:not([data-keys]) [data-desk-composer] { padding-block-end: max(8px, env(safe-area-inset-bottom)); }
.adm-sup-thread [data-desk-composer] > div {
  display: flex; flex-direction: column; min-block-size: 0; inline-size: 100%;
}
.adm-sup-thread [data-desk-composer] > div > :not([data-quick-replies]) { flex-shrink: 0; }
.adm-sup-thread [data-desk-composer] textarea {
  max-block-size: max(46px, 30cqh); min-block-size: 44px; padding-inline: 12px;
  background-color: var(--color-surface); border-radius: 12px; line-height: 1.5;
}
.adm-sup-thread [data-desk-composer] form { gap: 4px; }
.adm-sup-thread [data-desk-composer] [type="submit"] {
  min-block-size: 44px; padding-inline: 0; border-radius: 12px;
}
.adm-sup-thread [data-desk-composer] [type="submit"]:enabled {
  color: var(--color-accent-contrast); background: var(--adm-gold); border-color: transparent;
}
.adm-sup-thread [data-composer-tray] { flex-wrap: nowrap; overflow-x: auto; padding: 8px; margin: 0; }
.adm-sup-thread [data-composer-tray] > li { flex-shrink: 0; }
.adm-sup-tools, .adm-sup-draft-note {
  display: flex; align-items: center; gap: 2px; min-inline-size: 0; font-size: 13px;
}
.adm-sup-tools { min-block-size: 44px; margin-inline: -4px; }
.adm-sup-tools .lv-button, .adm-sup-draft-note .lv-button {
  min-block-size: 42px; padding: 3px 8px; font-size: 13px; gap: 6px; border-radius: 8px; white-space: nowrap;
}
.adm-sup-tools .lv-button svg, .adm-sup-match { color: var(--adm-gold); }
.adm-sup-tools [aria-expanded="true"] { background: var(--color-surface-selected); color: var(--color-text-primary); }
.adm-sup-suggest {
  min-inline-size: 0; margin-inline-start: auto; padding-inline: 10px; min-block-size: 40px;
  font-weight: 600; text-align: end; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  color: var(--adm-gold); cursor: pointer; border-radius: 8px;
  background: color-mix(in oklab, var(--adm-gold) 8%, transparent); border: 1px solid var(--adm-line);
}
.adm-sup-suggest > span { color: var(--color-text-secondary); font-weight: 400; margin-inline-end: 4px; }
.adm-sup-suggest:hover { background: var(--color-surface-selected); }
.adm-sup-draft-note { padding-inline-start: 10px; margin-block-end: 6px; border-radius: 8px; background: var(--color-surface-selected); }
.adm-sup-draft-note > span { flex: 1; line-height: 1.5; max-block-size: 5em; overflow-y: auto; }
.adm-sup-draft-note[data-draft-status="error"] { border-inline-start: 3px solid var(--color-danger); }
.adm-sup-thread [data-quick-replies] {
  position: relative; inset: auto; min-block-size: 0; block-size: min(360px, 64cqh); margin: 4px 0;
  border: 1px solid var(--adm-line); border-radius: 10px; box-shadow: none;
}
.adm-sup-thread [data-quick-replies] > div { padding: 4px; gap: 2px; }
.adm-sup-thread [data-quick-replies] input { min-block-size: 40px; font-size: 16px; padding-inline-end: 6px; }
.adm-sup-thread [data-reply-lang] { padding-inline: 7px; min-block-size: 40px; }
.adm-sup-thread [data-quick-reply] > span { font-size: 13px; line-height: 1.55; }
.adm-sup-thread [data-quick-reply][aria-selected="true"] { box-shadow: inset 0 0 0 1px var(--adm-gold); }
@container support-thread (max-width: 410px) {
  .adm-sup-suggest > span { display: none; }
  .adm-sup-thread [data-quick-replies] > div { flex-wrap: wrap; }
  .adm-sup-thread [data-quick-replies] label { flex-basis: calc(100% - 54px); }
  .adm-sup-thread [data-quick-replies] label + [role="group"] { order: 1; inline-size: 100%; }
  .adm-sup-thread [data-quick-replies] label + [role="group"] button { flex: 1; }
}
@container support-thread (max-height: 340px) {
  .adm-sup-thread [data-desk-composer] textarea { max-block-size: max(46px, 22cqh); }
  .adm-sup-thread [data-desk-composer]:has([data-quick-replies]) .adm-sup-tools { display: none; }
  .adm-sup-thread [data-quick-replies] { block-size: 100cqh; }
  .adm-sup-thread [data-quick-replies] + .adm-sup-tools ~ [data-composer-tray] { display: none; }
  .adm-sup-draft-note > span { max-block-size: 3em; }
}
.adm-sup-pane[data-keys] .adm-sup-handoff { max-block-size: 16cqh; }
`;
