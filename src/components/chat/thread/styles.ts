/**
 * THE CONVERSATION'S OWN STYLES, carried by the lazy chat chunk and drawn as
 * one <style> (the way src/components/home/WinterStory.tsx does): the site
 * stylesheet every visitor downloads is at its gate and gains nothing here.
 * Colours are the design tokens only, so both themes follow by themselves.
 * Motion is transform and opacity only, and fades alone when the reader asked
 * for less.
 */
export const CHAT_CSS = `
.lvc{--lvc-me:color-mix(in oklab,var(--color-gold) 20%,var(--color-surface-raised));--lvc-them:var(--color-surface-raised);--lvc-r:18px;--lvc-s:6px;position:relative}
.lvc>header [data-chat-context]{line-height:1.5}
@media(max-width:639px){.lvc>.lv-character-header{grid-template-columns:minmax(0,1fr) var(--lv-header-hit) auto;column-gap:12px}}
.lvc-stage{position:relative;display:flex;flex-direction:column}
.lvc-list{position:relative;scroll-padding-top:56px;overflow-anchor:none;-webkit-overflow-scrolling:touch;padding:12px 10px 10px}
.lvc-in{min-height:calc(100% + 1px);display:flex;flex-direction:column;justify-content:flex-end}
.lvc-top{display:flex;justify-content:center;min-height:44px;align-items:center}
.lvc-day{position:sticky;top:0;z-index:2;display:flex;justify-content:center;padding:8px 0;pointer-events:none;transition:opacity .3s}
.lvc-day span,.lvc-new span{border-radius:99px;padding:3px 11px;font-size:12px;line-height:18px;font-weight:600;color:var(--color-text-secondary);background:color-mix(in oklab,var(--color-surface) 92%,transparent);box-shadow:0 1px 2px var(--clay-contact)}
.lvc-day[data-stuck]{opacity:0}
.lvc-list[data-scrolling] .lvc-day[data-stuck]{opacity:1}
.lvc-new{display:flex;align-items:center;gap:10px;margin:12px 0 8px}
.lvc-new:before,.lvc-new:after{content:"";flex:1;height:1px;background:color-mix(in oklab,var(--color-gold) 40%,transparent)}
.lvc-new span{color:var(--color-gold)}
.lvc-row{position:relative;display:flex;align-items:flex-end;gap:6px;padding:2px 4px}
.lvc-block{position:relative;margin-inline:-10px;padding-inline:10px;contain-intrinsic-size:auto 2000px}
.lvc-block[data-skip]{content-visibility:auto}
.lvc-row[data-first]{padding-top:10px}
.lvc-row[data-mine]{justify-content:flex-end}
.lvc-row[data-sys]{justify-content:center;padding:8px 0 4px}
.lvc-row[data-sys]>*{width:100%}
.lvc-av{width:28px;height:28px;flex:none;border-radius:50%;overflow:hidden;display:grid;place-items:center;font-size:12px;font-weight:700;color:var(--color-text-secondary)}
.lvc-av[data-on]{background:var(--color-surface-raised)}
.lvc-av img{width:100%;height:100%;object-fit:cover}
.lvc-col{display:flex;flex-direction:column;align-items:flex-start;min-width:0;max-width:min(82%,34rem)}
.lvc-row[data-mine] .lvc-col{align-items:flex-end}
.lvc-row[data-wide] .lvc-col{width:min(90%,27rem);max-width:calc(100% - 34px)}
.lvc-row[data-wide] .lvc-bub{width:100%}
.lvc-row[data-wide] .lvc-bub>article,.lvc-row[data-wide] .lvc-bub>div{max-width:none;margin-top:0}
.lvc-bub{position:relative;max-width:100%;min-width:0;border-radius:var(--lvc-r);outline:none;color:var(--color-text-primary);font-size:15px;line-height:1.5;touch-action:pan-y;transition:transform .25s cubic-bezier(.2,.8,.2,1)}
.lvc-bub[data-drag]{transition:none}
.lvc-bub[data-fill]{background:var(--lvc-them);box-shadow:0 1px 1.5px var(--clay-contact)}
[data-mine] .lvc-bub[data-fill]{background:var(--lvc-me)}
.lvc-row:not([data-first]) .lvc-bub{border-start-start-radius:var(--lvc-s)}
.lvc-row:not([data-last]) .lvc-bub{border-end-start-radius:var(--lvc-s)}
.lvc-row[data-mine] .lvc-bub{border-radius:var(--lvc-r)}
.lvc-row[data-mine]:not([data-first]) .lvc-bub{border-start-end-radius:var(--lvc-s)}
.lvc-row[data-mine]:not([data-last]) .lvc-bub{border-end-end-radius:var(--lvc-s)}
.lvc-row[data-last] .lvc-bub[data-fill]{border-end-start-radius:3px}
.lvc-row[data-mine][data-last] .lvc-bub[data-fill]{border-end-start-radius:var(--lvc-r);border-end-end-radius:3px}
.lvc-bub:focus-visible{box-shadow:0 0 0 2px var(--color-canvas),0 0 0 4px var(--color-focus)}
.lvc-bub[data-open]:not(:focus-visible){box-shadow:0 0 0 2px color-mix(in oklab,var(--color-gold) 60%,transparent)}
.lvc-row[data-flash]:before{content:"";position:absolute;inset:0 -10px;background:color-mix(in oklab,var(--color-gold) 18%,transparent);animation:lvc-flash 1.5s ease-out forwards}
.lvc-t{display:flow-root;padding:9px 13px 8px;white-space:pre-wrap;overflow-wrap:anywhere}
.lvc-t[data-cap]{padding-top:5px}
.lvc-t a{color:inherit;text-decoration:underline;text-underline-offset:3px;text-decoration-color:color-mix(in oklab,currentColor 45%,transparent);border-radius:4px}
.lvc-ltr{direction:ltr;unicode-bidi:isolate}
.lvc-meta{display:inline-flex;align-items:center;gap:4px;font-size:12px;line-height:16px;color:var(--color-text-secondary);white-space:nowrap;font-variant-numeric:tabular-nums;user-select:none;-webkit-user-select:none}
[data-mine] .lvc-meta{color:var(--color-text-secondary)}
[dir=ltr] .lvc-t .lvc-meta{float:right;margin:7px 0 -2px 12px}
[dir=rtl] .lvc-t .lvc-meta{float:left;margin:7px 12px -2px 0}
.lvc-meta svg{flex:none}
.lvc-meta[data-seen] svg{color:var(--color-gold)}
.lvc-under{padding:4px 6px 0}
.lvc-big{font-size:44px;line-height:1.15;padding:2px 4px}
.lvc-was{margin:0 12px 7px;padding-top:5px;border-top:1px solid color-mix(in oklab,var(--color-text-primary) 12%,transparent);font-size:13px;line-height:19px;color:var(--color-text-muted);white-space:pre-wrap;overflow-wrap:anywhere}
.lvc-was b,.lvc-was span{display:block}
.lvc-was b{font-size:11px;font-weight:500}
.lvc-gone{font-style:italic;color:var(--color-text-muted)}
.lvc-quote{display:block;width:calc(100% - 12px);margin:6px 6px 0;padding:5px 10px;border-radius:10px;border-inline-start:3px solid var(--color-gold);background:color-mix(in oklab,var(--color-text-primary) 6%,transparent);text-align:start;font-size:13px;line-height:18px;min-width:0}
.lvc-quote b{display:block;font-weight:700;color:var(--color-gold)}
.lvc-quote span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--color-text-secondary)}
.lvc-pic{position:relative;display:block;overflow:hidden;border-radius:inherit;background:var(--color-surface-selected);max-width:100%}
.lvc-pic[data-in]{margin:4px 4px 0;border-radius:14px;max-width:calc(100% - 8px)}
.lvc-pic img,.lvc-pic video{display:block;width:100%;height:100%;max-height:none;object-fit:cover}
.lvc-pic video{object-fit:contain;background:#000}
.lvc-pic:after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px rgb(128 128 128/.18);pointer-events:none}
.lvc-pic>.lvc-meta{position:absolute;inset-inline-end:8px;bottom:7px;padding:1px 7px;border-radius:99px;background:rgb(0 0 0/.55);color:#fff}
.lvc-pic>.lvc-meta[data-seen] svg{color:#ffe08a}
.lvc-none{display:grid;place-items:center;align-content:center;gap:6px;height:100%;font-size:12px;color:var(--color-text-muted)}
.lvc-up{position:absolute;inset:0;display:grid;place-items:center;background:rgb(0 0 0/.28)}
.lvc-ring{position:relative;display:grid;place-items:center;width:48px;height:48px;border-radius:50%;color:#fff;background:rgb(0 0 0/.55)}
.lvc-ring circle{fill:none;stroke-width:3;stroke:rgb(255 255 255/.25)}
.lvc-ring circle+circle{stroke:#fff;stroke-linecap:round;transform:rotate(-90deg);transform-origin:50% 50%;transition:stroke-dashoffset .2s linear}
.lvc-ring>svg:first-child{position:absolute;inset:0}
.lvc-file{display:flex;align-items:center;gap:10px;padding:8px 10px 2px;min-height:44px;min-width:200px}
.lvc-file .lvc-ring{flex:none}
.lvc-voice{display:flex;align-items:center;gap:8px;padding:6px 10px 0;width:min(270px,66vw)}
.lvc-play{position:relative;width:40px;height:40px;flex:none;display:grid;place-items:center;border-radius:50%;color:var(--color-canvas);background:var(--color-text-primary);transition:transform .1s}
.lvc-play:active{transform:scale(.94)}
.lvc-play:after{content:"";position:absolute;inset:-3px}
.lvc-track{flex:1;min-width:0;height:32px;margin:0;appearance:none;-webkit-appearance:none;background:transparent;cursor:pointer;touch-action:none}
.lvc-track::-webkit-slider-runnable-track{height:4px;border-radius:9px;background:linear-gradient(to right,var(--color-gold) var(--p),color-mix(in oklab,var(--color-text-primary) 22%,transparent) 0)}
.lvc-track::-moz-range-track{height:4px;border-radius:9px;background:linear-gradient(to right,var(--color-gold) var(--p),color-mix(in oklab,var(--color-text-primary) 22%,transparent) 0)}
.lvc-track::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;margin-top:-5px;border-radius:50%;background:var(--color-gold)}
.lvc-track::-moz-range-thumb{width:14px;height:14px;border:0;border-radius:50%;background:var(--color-gold)}
.lvc-rate{position:relative;flex:none;min-width:38px;height:26px;border-radius:99px;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--color-text-secondary);background:color-mix(in oklab,var(--color-text-primary) 9%,transparent)}
.lvc-rate:after{content:"";position:absolute;inset:-9px -3px}
.lvc-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 12px 6px;min-height:20px}
.lvc-reacts{display:flex;flex-wrap:wrap;gap:4px;margin:-6px 8px 2px;position:relative;z-index:1}
.lvc-reacts button,.lvc-reacts span{position:relative;display:inline-flex;align-items:center;gap:3px;height:26px;padding:0 8px;border-radius:99px;font-size:14px;line-height:1;background:var(--color-surface);box-shadow:0 0 0 1px var(--color-border-subtle);color:var(--color-text-secondary)}
.lvc-reacts button:after{content:"";position:absolute;inset:-9px 0}
.lvc-reacts [data-on]{background:color-mix(in oklab,var(--color-gold) 22%,var(--color-surface));box-shadow:0 0 0 1px color-mix(in oklab,var(--color-gold) 60%,transparent);color:var(--color-text-primary)}
.lvc-reacts b{font-size:11px;font-weight:700;font-variant-numeric:tabular-nums}
.lvc-fail{display:flex;align-items:center;flex-wrap:wrap;gap:0 10px;padding:2px 4px 0;font-size:12px;color:var(--color-danger);max-width:20rem}
.lvc-fail>span{display:inline-flex;align-items:center;gap:4px;font-weight:700}
.lvc-fail small{flex-basis:100%;font-size:12px;color:var(--color-text-secondary)}
.lvc-fail button{min-height:44px;padding:0 4px;font-weight:700;text-decoration:underline;text-underline-offset:3px}
.lvc-more{position:relative;flex:none;align-self:center;width:32px;height:32px;display:none;place-items:center;border-radius:50%;color:var(--color-text-muted);opacity:0;transition:opacity .12s}
.lvc-more:after{content:"";position:absolute;inset:-6px}
.lvc-row[data-mine] .lvc-more{order:-1}
.lvc-more:hover{background:var(--color-surface-raised);color:var(--color-text-primary)}
.lvc-swipe{position:absolute;top:50%;width:34px;height:34px;margin-top:-17px;display:grid;place-items:center;border-radius:50%;background:var(--color-surface-raised);color:var(--color-text-primary);opacity:0;pointer-events:none}
[dir=rtl] .lvc-swipe{left:0}
[dir=ltr] .lvc-swipe{right:0}
.lvc-jump-slot:empty,.lvc-jump-slot:has(.lvc-jump:not([data-on])){display:none}
.lvc-jump{position:relative;display:none;width:44px;height:44px;place-items:center;border-radius:50%;background:var(--color-surface-raised);color:var(--color-text-primary)}
.lvc-jump[data-on]{display:grid}
.lvc-stage>.lvc-jump{position:absolute;bottom:12px;inset-inline-end:12px;z-index:3;box-shadow:0 0 0 1px var(--color-border-subtle),0 4px 14px var(--clay-ambient)}
@media(max-width:479px){.lvc-jump-slot:has([data-on]) + [data-chat-orders] span{display:none}}
.lvc-jump[data-on]:active{transform:scale(.95)}
.lvc-jump b{position:absolute;top:-6px;inset-inline-end:-4px;min-width:20px;height:20px;padding:0 6px;border-radius:99px;font-size:11px;line-height:20px;text-align:center;font-variant-numeric:tabular-nums;background:var(--color-gold);color:var(--color-canvas)}
.lvc-net{position:absolute;top:8px;left:50%;z-index:4;transform:translateX(-50%);max-width:calc(100% - 24px);width:max-content;padding:6px 14px;border-radius:99px;font-size:12px;line-height:18px;font-weight:600;text-align:center;color:var(--color-text-primary);background:var(--color-surface-raised);box-shadow:0 0 0 1px var(--color-border-subtle),0 4px 14px var(--clay-ambient);animation:lvc-fade .2s}
.lvc-drop{position:absolute;inset:8px;z-index:5;display:grid;place-items:center;border-radius:18px;border:2px dashed var(--color-gold);background:color-mix(in oklab,var(--color-surface) 92%,transparent);font-weight:700;color:var(--color-text-primary);pointer-events:none}
.lvc-menu{width:min(292px,calc(100vw - 16px));padding:6px}
.lvc-faces{display:flex;justify-content:space-between;padding-bottom:6px}
.lvc-faces:not(:last-child){margin-bottom:6px;border-bottom:1px solid var(--color-border-subtle)}
.lvc-menu button{display:flex;align-items:center;gap:12px;width:100%;min-height:44px;padding:0 12px;border-radius:12px;font-size:14px;text-align:start;color:var(--color-text-primary)}
.lvc-menu button:hover,.lvc-menu button:focus-visible{background:var(--color-surface-selected);outline:none}
.lvc-menu button:focus-visible{box-shadow:inset 0 0 0 2px var(--color-focus)}
.lvc-menu button[data-danger]{color:var(--color-danger)}
.lvc-menu button[data-emoji]{width:44px;padding:0;justify-content:center;font-size:24px;border-radius:50%;transition:transform .1s}
.lvc-menu button[data-emoji]:active{transform:scale(.88)}
.lvc-menu button[aria-checked=true]{background:color-mix(in oklab,var(--color-gold) 26%,transparent)}
.lvc-bar{display:flex;align-items:center;gap:8px;padding:8px 10px 2px}
.lvc-bar .lvc-quote{flex:1;margin:0;width:auto}
.lvc-x{flex:none;width:44px;height:44px;display:grid;place-items:center;border-radius:50%;color:var(--color-text-secondary)}
.lvc-x:hover{color:var(--color-text-primary)}
.lvc-strip{display:flex;align-items:center;gap:10px;margin:8px 12px 0;padding:8px;border-radius:14px;background:var(--color-surface-raised)}
.lvc-strip>span:first-child{width:44px;height:44px;flex:none;border-radius:9px;overflow:hidden;display:grid;place-items:center;background:var(--color-surface-selected)}
.lvc-strip img{width:100%;height:100%;object-fit:cover}
.lvc-strip p{flex:1;min-width:0;font-size:13px;line-height:18px;color:var(--color-text-primary)}
.lvc-strip p *{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lvc-strip .lvc-x{margin:-4px}
.lvc-tray{display:flex;gap:10px;overflow-x:auto;padding:10px 16px 2px;scrollbar-width:none}
.lvc-tray li{position:relative;flex:none;width:72px;height:72px;border-radius:14px;background:var(--color-surface-selected)}
.lvc-tray img,.lvc-tray video{width:100%;height:100%;object-fit:cover;border-radius:inherit}
.lvc-tray p{display:grid;place-items:center;align-content:center;gap:4px;height:100%;padding:6px;font-size:12px;line-height:15px;color:var(--color-text-secondary);overflow-wrap:anywhere;text-align:center;overflow:hidden}
.lvc-tray button{position:absolute;top:-6px;inset-inline-end:-6px;width:24px;height:24px;display:grid;place-items:center;border-radius:50%;color:var(--color-canvas);background:var(--color-text-primary);box-shadow:0 0 0 2px var(--color-surface)}
.lvc-tray button:after{content:"";position:absolute;inset:-10px}
.lvc-grow{display:grid;flex:1;min-width:0;max-height:160px;overflow:hidden}
.lvc-grow:after{content:attr(data-v) " ";visibility:hidden;pointer-events:none}
.lvc-grow:after,.lvc-grow textarea{grid-area:1/1;width:100%;min-height:44px;max-height:160px;padding:10px 0;border:0;font:inherit;font-size:16px;line-height:24px;white-space:pre-wrap;overflow-wrap:anywhere}
.lvc-grow textarea{resize:none;outline:none;background:transparent;color:var(--color-text-primary);overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none}
.lvc-grow textarea::placeholder{color:var(--color-text-muted)}
.lvc[data-keys] [data-chat-composer]{padding-bottom:0}
.lvc [data-enter]{animation:lvc-in .18s cubic-bezier(.2,.8,.2,1)}
@keyframes lvc-in{from{opacity:0;transform:translateY(8px)}}
@keyframes lvc-fade{from{opacity:0}}
@keyframes lvc-flash{from{opacity:1}60%{opacity:1}to{opacity:0}}
@media(hover:hover) and (pointer:fine){.lvc-row[data-wide] .lvc-col{max-width:calc(100% - 72px)}.lvc-more{display:grid}.lvc-row:hover .lvc-more,.lvc-more:focus-visible,.lvc-more[aria-expanded=true]{opacity:1}}
@media(pointer:coarse){.lvc-bub{user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}}
@media(min-width:640px){.lvc-list{padding-inline:20px}.lvc-in{width:100%;max-width:860px;margin-inline:auto}}
@media(min-width:960px){.lvc [data-chat-composer]{padding-inline:max(0px,calc((100% - 892px)/2))}}
@media(prefers-reduced-motion:reduce){.lvc[data-keys] [data-chat-composer]{padding-bottom:0}
.lvc [data-enter]{animation-name:lvc-fade}.lvc-bub,.lvc-jump,.lvc-play,.lvc-menu button[data-emoji]{transition:opacity .18s}.lvc-jump{transform:none}}
`;
