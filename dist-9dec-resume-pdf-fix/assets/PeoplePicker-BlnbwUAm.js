import{a as r,j as s,X as v}from"./index-D_GEDXKe.js";import{r as p}from"./vendor-VWx2Teg4.js";import{r as z,n as C}from"./work-dlueTz9t.js";import{G as u,I as D,j as _}from"./auth-KAzxoQbL.js";/**
 * @license lucide-react v1.55.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const x={name:"circle-check",size:24,node:[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"m16 9-5.5 5.5L8 12",key:"xofnsj"}]],aliases:["check-circle-2"]};x.node;const P=r(x);/**
 * @license lucide-react v1.55.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const f={name:"circle-dashed",size:24,node:[["path",{d:"M10.1 2.182a10 10 0 0 1 3.8 0",key:"5ilxe3"}],["path",{d:"M13.9 21.818a10 10 0 0 1-3.8 0",key:"11zvb9"}],["path",{d:"M17.609 3.721a10 10 0 0 1 2.69 2.7",key:"1iw5b2"}],["path",{d:"M2.182 13.9a10 10 0 0 1 0-3.8",key:"c0bmvh"}],["path",{d:"M20.279 17.609a10 10 0 0 1-2.7 2.69",key:"1ruxm7"}],["path",{d:"M21.818 10.1a10 10 0 0 1 0 3.8",key:"qkgqxc"}],["path",{d:"M3.721 6.391a10 10 0 0 1 2.7-2.69",key:"1mcia2"}],["path",{d:"M6.391 20.279a10 10 0 0 1-2.69-2.7",key:"1fvljs"}]]};f.node;const S=r(f);/**
 * @license lucide-react v1.55.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const k={name:"list-checks",size:24,node:[["path",{d:"M13 5h8",key:"a7qcls"}],["path",{d:"M13 12h8",key:"h98zly"}],["path",{d:"M13 19h8",key:"c3s6r1"}],["path",{d:"m3 17 2 2 4-4",key:"1jhpwq"}],["path",{d:"m3 7 2 2 4-4",key:"1obspn"}]]};k.node;const A=r(k);/**
 * @license lucide-react v1.55.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const y={name:"users",size:24,node:[["path",{d:"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",key:"1yyitq"}],["path",{d:"M16 3.128a4 4 0 0 1 0 7.744",key:"16gr8j"}],["path",{d:"M22 21v-2a4 4 0 0 0-3-3.87",key:"kshegd"}],["circle",{cx:"9",cy:"7",r:"4",key:"nufk8"}]]};y.node;const E=r(y);function R({value:a,onChange:c,placeholder:b="Add people…",max:l=50,exclude:g=[]}){const[i,d]=p.useState(""),[m,t]=p.useState(!1),j=z(i),w=new Set([...a.map(e=>e.id),...g]),o=(j.data??[]).filter(e=>!w.has(e.id)),M=C(m&&o.length>0,()=>t(!1));return s.jsxs("div",{ref:M,className:"relative",children:[s.jsxs("div",{className:"flex min-h-10 flex-wrap items-center gap-1.5 rounded-xl border border-border bg-surface px-2 py-1.5 focus-within:border-brand focus-within:ring-2 focus-within:ring-focus-ring/30",children:[a.map(e=>s.jsxs("span",{className:"flex items-center gap-1 rounded-full bg-brand-surface py-0.5 pl-0.5 pr-1.5 text-xs text-brand-text",children:[s.jsx(u,{name:e.name,size:"sm"}),e.name,s.jsx("button",{type:"button",onClick:()=>c(a.filter(n=>n.id!==e.id)),className:"rounded-full p-0.5 hover:bg-iris-100","aria-label":`Remove ${e.name}`,children:s.jsx(v,{className:"size-3"})})]},e.id)),a.length<l&&s.jsx(D,{value:i,onChange:e=>{d(e.target.value),t(!0)},onFocus:()=>t(!0),placeholder:a.length?"":b,className:"h-7 min-w-32 flex-1 border-0 px-1 shadow-none focus:ring-0"})]}),m&&o.length>0&&s.jsx("div",{className:"absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-xl border border-border bg-surface p-1 shadow-3 scroll-quiet",children:o.map(e=>{var n,h;return s.jsxs("button",{type:"button",onMouseDown:N=>N.preventDefault(),onClick:()=>{c([...a,{id:e.id,name:e.fullName}]),d(""),a.length+1>=l&&t(!1)},className:_("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-bg-subtle"),children:[s.jsx(u,{name:e.fullName,size:"sm"}),s.jsxs("span",{className:"min-w-0 flex-1",children:[s.jsx("span",{className:"block truncate text-fg",children:e.fullName}),s.jsx("span",{className:"block truncate text-xs text-fg-muted",children:[(n=e.designation)==null?void 0:n.name,(h=e.department)==null?void 0:h.name].filter(Boolean).join(" · ")})]})]},e.id)})})]})}export{P as C,A as L,R as P,E as U,S as a};
