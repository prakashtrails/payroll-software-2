import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { FEATURE_REGISTRY } from '@/lib/featureRegistry';
import { SUPPORT_EMAIL, CLIENTS } from '@/lib/siteContent';
import './LandingPage.css';

const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.crewcore.app';
// "Crew Core HR" on the App Store (same bundle id, com.crewcore.app).
const APP_STORE_URL = 'https://apps.apple.com/in/app/crew-core-hr/id6805603247';

// Icons for every entry in FEATURE_REGISTRY: kept here rather than in the
// registry, since this page is the only consumer that needs per-item icons.
const FEATURE_ICONS = {
  employees: 'fa-users', attendance: 'fa-fingerprint', shift_roster: 'fa-calendar-days',
  employee_calendar: 'fa-calendar-alt', late_comers_report: 'fa-clock', master_report: 'fa-file-alt', helpdesk: 'fa-headset',
  announcements: 'fa-bullhorn', policies: 'fa-file-contract', onboarding: 'fa-door-open', joining_forms: 'fa-id-badge',
  offboarding: 'fa-door-closed', training: 'fa-graduation-cap', assets: 'fa-laptop', team_chat: 'fa-comments',
  projects: 'fa-diagram-project', grievances: 'fa-gavel', outlets_multi_branch: 'fa-store',
  leave_requests: 'fa-calendar-minus', regularize_attendance: 'fa-clock-rotate-left',
  wfh_requests: 'fa-house-laptop', special_requests: 'fa-inbox', expense_claims: 'fa-receipt',
  travel_requests: 'fa-plane', leave_setup: 'fa-sliders', tax_declaration: 'fa-file-invoice',
  hiring: 'fa-briefcase', headcount_requests: 'fa-user-plus', interviews: 'fa-comments',
  offer_letters: 'fa-file-signature', refer: 'fa-share-nodes',
  performance_kras: 'fa-bullseye', performance_one_on_ones: 'fa-people-arrows',
  performance_feedback: 'fa-comment-dots', performance_pip: 'fa-chart-line', performance_reviews: 'fa-star',
  salary_structure: 'fa-sitemap', run_payroll: 'fa-money-bill-wave', payslips: 'fa-file-invoice-dollar',
  advances_loans: 'fa-hand-holding-dollar', salary_additions: 'fa-coins', tax_slabs: 'fa-percent',
  approval_chains: 'fa-route',
  tasks: 'fa-list-check', task_reminders: 'fa-bell', org_hierarchy: 'fa-sitemap',
  profile_verification: 'fa-id-card', careers_page: 'fa-globe', recruitment_pipeline: 'fa-filter',
  geofencing: 'fa-location-crosshairs', live_tracking: 'fa-location-dot',
  ai_assistant: 'fa-robot', ai_meetings: 'fa-microphone-lines',
  ats_screening: 'fa-ranking-star', ats_ai: 'fa-wand-magic-sparkles',
};

const CATEGORY_META = {
  General:     { icon: 'fa-layer-group', blurb: 'The everyday tools every company gets' },
  Requests:    { icon: 'fa-inbox',       blurb: 'Employee requests and approvals' },
  Hiring:      { icon: 'fa-briefcase',   blurb: 'From job posting to signed offer letter' },
  Performance: { icon: 'fa-trophy',      blurb: 'Goals, feedback and review cycles' },
  Payroll:     { icon: 'fa-wallet',      blurb: 'Salary structure through payslip delivery' },
  System:      { icon: 'fa-gears',       blurb: 'Configuration that powers everything else' },
  Premium:     { icon: 'fa-gem',         blurb: 'Add-ons you can switch on per company' },
};
const CATEGORY_ORDER = ['General', 'Requests', 'Hiring', 'Performance', 'Payroll', 'System', 'Premium'];
const FEATURE_CATEGORIES = CATEGORY_ORDER.map((category) => ({
  category,
  ...CATEGORY_META[category],
  items: FEATURE_REGISTRY.filter((f) => f.category === category).sort((a, b) => a.sort_order - b.sort_order),
})).filter((c) => c.items.length);

const MARQUEE_A = ['Attendance', 'Payroll', 'Leave', 'Shift Roster', 'Payslips', 'Geofencing', 'Live Tracking', 'SMS OTP Login', 'Advances & Loans', 'Expense Claims', 'Org Hierarchy', 'Late Comers Report'];
const MARQUEE_B = ['Task Management', 'Reminders on Slack, WhatsApp & Email', 'Messages', 'Performance', '1:1s', 'Hiring Pipeline', 'Careers Page', 'Offer Letters', 'Onboarding', 'AI Assistant', 'AI Meeting Notes'];

const PAINS = [
  'Attendance copied by hand from the biometric machine into Excel',
  'Leave balances that never match what employees think they have',
  'Late marks, OT and half days worked out with a calculator on payday',
  'Payslips made one by one, then sent on WhatsApp',
  'Approvals lost in chats, with no record of who said yes',
];
const GAINS = [
  'Punches sync in and attendance builds itself',
  'Leave balances update the moment a request is approved',
  'Late, OT and half-day rules applied the same way every month',
  'Payroll runs in one go, payslips reach every employee',
  'Every approval follows a chain you set, with a full history',
];

const STEPS = [
  { icon: 'fa-fingerprint', title: 'Punch', text: 'Staff clock in on the biometric device, or on the app inside a geofence.' },
  { icon: 'fa-rotate', title: 'Sync', text: 'Punches flow into CrewCore and the attendance register fills itself.' },
  { icon: 'fa-user-check', title: 'Approve', text: 'Leave, regularisations and requests go up the approval chain you set.' },
  { icon: 'fa-calculator', title: 'Calculate', text: 'Paid days, late marks, OT, PF and deductions are worked out for you.' },
  { icon: 'fa-paper-plane', title: 'Deliver', text: 'Run payroll and every employee gets their payslip on the app.' },
];

// Feature rows: each pairs copy with a realistic product "screen" built in
// HTML (sample data only, no real employees), so it stays crisp at any size.
const SHOWCASE = [
  {
    key: 'attendance', kicker: 'Time & attendance', icon: 'fa-fingerprint', tone: 'violet',
    title: 'Attendance Management',
    text: 'Punches from biometric devices and geofenced app clock-ins land in one register as they happen. Shifts, late marks, half days and overtime are worked out for you, with no manual entry.',
    link: 'Explore attendance',
    Visual: AttendanceVisual,
  },
  {
    key: 'leave', kicker: 'Leave', icon: 'fa-calendar-minus', tone: 'green',
    title: 'Leave Management',
    text: 'Employees apply from their phone and managers approve in a tap. Balances, accruals and the team calendar update on their own, so nobody has to ask HR how many leaves are left.',
    link: 'Explore leave',
    Visual: LeaveVisual,
  },
  {
    key: 'payroll', kicker: 'Payroll', icon: 'fa-wallet', tone: 'amber',
    title: 'Salary & Payroll',
    text: 'Salary structures, attendance, PF, tax and advance recoveries come together in one payroll run. Every employee gets a clear payslip on the app the same day.',
    link: 'Explore payroll',
    Visual: PayslipVisual,
  },
  {
    key: 'tasks', kicker: 'Tasks', icon: 'fa-list-check', tone: 'blue',
    title: 'Task Management',
    text: 'Assign work with due dates and priorities, track it on a board, and let daily reminders on Slack, WhatsApp and email do the follow-up for you.',
    link: 'Explore tasks',
    Visual: TasksVisual,
  },
  {
    key: 'performance', kicker: 'Performance', icon: 'fa-bullseye', tone: 'rose',
    title: 'Performance & KPIs',
    text: 'Company goals cascade into KPI scorecards. Teams post monthly updates, managers approve them, and 1:1s, feedback and review cycles sit right alongside.',
    link: 'Explore performance',
    Visual: KpiVisual,
  },
  {
    key: 'hiring', kicker: 'Hiring', icon: 'fa-briefcase', tone: 'teal',
    title: 'Hiring & Onboarding',
    text: 'Your careers page feeds one pipeline. Screen candidates with AI help, schedule interviews, send the offer letter and hand over a joining form, all without leaving CrewCore.',
    link: 'Explore hiring',
    Visual: HiringVisual,
  },
];

const OWNER_POINTS = [
  'One dashboard for every branch and outlet',
  'Payroll cost, attendance and leave at a glance',
  'Approval chains so nothing moves without a yes',
  'Role-based access: people see only what they should',
];
const EMPLOYEE_POINTS = [
  'Clock in from the app, inside the geofence',
  'Apply for leave and see the balance instantly',
  'Download payslips any time',
  'Sign in with an SMS code, no password needed',
];

const FAQS = [
  {
    q: 'Is our company\'s data kept separate from other companies?',
    a: 'Yes. CrewCore is multi-tenant by design: every company\'s data is isolated, and inside your company role-based access decides who can see what.',
  },
  {
    q: 'Can we use it across several branches or outlets?',
    a: 'Yes. You can run multiple outlets with their own geofences and shifts, and see them together on combined and group dashboards.',
  },
  {
    q: 'Do employees need a work email to use it?',
    a: 'No. Staff without a work email can sign in on the CrewCore mobile app (Android or iPhone) with a one-time SMS code.',
  },
  {
    q: 'Which features are add-ons?',
    a: 'The AI Assistant, AI Meeting Notes and Live Tracking are add-ons you can switch on per company. Everything else is part of the platform, and you choose which modules to turn on.',
  },
  {
    q: 'How do we get started?',
    a: 'Register your company, add your employees and set up your shifts and salary structures. If you get stuck, email our support team and we will help you set up.',
  },
];

// Fades sections in as they scroll into view. Content is fully visible without
// JS or with reduced motion: the hidden state only applies once this runs.
function useScrollReveal(rootRef) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    const els = root.querySelectorAll('.reveal');
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    root.classList.add('reveal-ready');
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [rootRef]);
}

function useScrolled(threshold = 8) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > threshold);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [threshold]);
  return scrolled;
}

// Hero scene: laptop (HR dashboard) with a face-recognition terminal and the
// employee app at its edges. Laid out at a fixed design width and scaled to
// fit, so it reads the same on every screen. Sample data only.
const SCENE_W = 1120;
const SCENE_H = 600;

function useFitScale(ref, designWidth) {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setScale(Math.min(1, entry.contentRect.width / designWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, designWidth]);
  return scale;
}

function HeroVisual() {
  const fitRef = useRef(null);
  const scale = useFitScale(fitRef, SCENE_W);
  const rows = [
    ['Sneha Iyer', 'Store Ops', 'Face', '08:58', 'On time', 'ok'],
    ['Aman Gupta', 'Sales', 'Face', '09:22', 'Late 22m', 'warn'],
    ['Pooja Nair', 'Field team', 'Geofence', '08:51', 'On time', 'ok'],
    ['Karan Mehta', 'Accounts', 'Face', '09:04', 'On time', 'ok'],
    ['Vikram Singh', 'Warehouse', '—', '—', 'On leave', 'muted'],
  ];
  return (
    <div className="hs-fit" ref={fitRef} style={{ height: SCENE_H * scale }} aria-hidden="true">
      <div className="hs" style={{ width: SCENE_W, height: SCENE_H, transform: `scale(${scale})` }}>
        {/* Laptop */}
        <div className="hs-laptop">
          <div className="hs-lid">
            <div className="hs-app">
              <aside className="hs-nav">
                <div className="hs-logo"><span />CrewCore</div>
                {[['fa-house', 'Home', 1], ['fa-fingerprint', 'Attendance'], ['fa-calendar-minus', 'Leave'], ['fa-wallet', 'Payroll'], ['fa-list-check', 'Tasks'], ['fa-users', 'Employees']].map(([ic, t, on]) => (
                  <div className={`hs-nav-i${on ? ' on' : ''}`} key={t}><i className={`fas ${ic}`} />{t}</div>
                ))}
              </aside>
              <div className="hs-main">
                <div className="hs-top">
                  <div><small>Thursday, 11 December</small><b>Today&apos;s attendance</b></div>
                  <div className="hs-top-r"><span className="hs-live"><span />Live</span><span className="hs-btn">Run payroll</span></div>
                </div>
                <div className="hs-stats">
                  {[['Present', '118', '/124', 95], ['On leave', '4', '', 30], ['Late', '7', '', 45], ['Payroll', 'Ready', '', 100]].map(([k, v, s, w]) => (
                    <div key={k}><small>{k}</small><b>{v}<em>{s}</em></b><i><u style={{ width: `${w}%` }} /></i></div>
                  ))}
                </div>
                <div className="hs-table">
                  <div className="hs-tr th"><span>Employee</span><span>Source</span><span>In</span><span>Status</span></div>
                  {rows.map(([n, team, src, t, st, c]) => (
                    <div className="hs-tr" key={n}>
                      <span className="hs-who"><em>{n.split(' ').map((x) => x[0]).join('')}</em><span>{n}<small>{team}</small></span></span>
                      <span className="hs-src">{src === 'Face' && <i className="fas fa-face-smile" />}{src === 'Geofence' && <i className="fas fa-location-dot geo" />}{src}</span>
                      <span className="hs-time">{t}</span>
                      <span className={`hs-st ${c}`}><span />{st}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
          <div className="hs-deck" />
        </div>

        {/* Face terminal */}
        <div className="hs-face">
          <div className="hs-face-body">
            <span className="hs-face-cam" />
            <div className="hs-face-view">
              <svg viewBox="0 0 120 132" className="hs-person">
                <circle cx="60" cy="50" r="22" />
                <path d="M14 132c3-30 22-46 46-46s43 16 46 46z" />
              </svg>
              <div className="hs-facebox"><span className="k tl" /><span className="k tr" /><span className="k bl" /><span className="k br" /></div>
              <span className="hs-match"><i className="fas fa-check" /> Face matched</span>
            </div>
            <b><i className="fas fa-circle-check" /> Sneha Iyer</b>
            <small>Checked in · 08:58</small>
          </div>
          <div className="hs-face-neck" />
          <div className="hs-face-foot" />
        </div>

        {/* Phone: geofenced clock-in */}
        <div className="hs-phone">
          <div className="hs-island" />
          <small className="hs-ph-date">Thu, 11 Dec</small>
          <b className="hs-ph-hi">Hi, Pooja</b>
          <div className="hs-map">
            <span className="blk b1" /><span className="blk b2" /><span className="blk b3" /><span className="park" />
            <span className="road r1" /><span className="road r2" /><span className="road r3" />
            <span className="hs-fence" />
            <span className="hs-site"><i className="fas fa-store" /></span>
            <span className="hs-me">P</span>
            <span className="hs-map-tag"><i className="fas fa-location-dot" /> Andheri Store · 50 m</span>
          </div>
          <div className="hs-ph-clock">
            <div><small>Clocked in</small><b>08:51</b></div>
            <span className="hs-geo-ok"><i className="fas fa-circle-check" /> Inside geofence</span>
          </div>
          <div className="hs-ph-btn">Clock out</div>
        </div>
      </div>
    </div>
  );
}

// ---- Feature illustrations (sample data) ----
function FvShell({ tone, title, meta, children, float }) {
  return (
    <div className={`fv tone-${tone}`} aria-hidden="true">
      <div className="fv-back" />
      <div className="fv-card">
        <div className="fv-head"><b>{title}</b>{meta && <span>{meta}</span>}</div>
        <div className="fv-body">{children}</div>
      </div>
      {float && <div className="fv-float"><i className={`fas ${float.icon}`} /><span><b>{float.title}</b><small>{float.sub}</small></span></div>}
    </div>
  );
}

function AttendanceVisual() {
  const rows = [
    ['Aman Gupta', '09:22 AM', '22 min late', 'bad'],
    ['Sneha Iyer', '08:58 AM', 'On time', 'ok'],
    ['Karan Mehta', '09:09 AM', '9 min late', 'bad'],
    ['Pooja Nair', '08:51 AM', 'On time', 'ok'],
    ['Vikram Singh', '—', 'On leave', 'info'],
  ];
  return (
    <FvShell tone="violet" title="Attendance details" meta="Today · Main branch"
      float={{ icon: 'fa-fingerprint', title: 'Synced from biometric', sub: 'Just now' }}>
      <table className="fv-table">
        <thead><tr><th>Name</th><th>In time</th><th>Status</th></tr></thead>
        <tbody>
          {rows.map(([n, t, s, c]) => (
            <tr key={n}><td><span className="fv-person"><em>{n[0]}</em>{n}</span></td><td>{t}</td><td className={`st-${c}`}>{s}</td></tr>
          ))}
        </tbody>
      </table>
    </FvShell>
  );
}

function LeaveVisual() {
  const rows = [
    ['Sneha Iyer', 'Casual leave', '12–13 Dec', 'Approved', 'ok'],
    ['Rahul Das', 'Sick leave', '15 Dec', 'Pending', 'warn'],
    ['Meera Joshi', 'Earned leave', '22–26 Dec', 'Approved', 'ok'],
  ];
  return (
    <FvShell tone="green" title="Leave requests" meta="This week"
      float={{ icon: 'fa-circle-check', title: 'Leave approved', sub: 'Balance updated' }}>
      <table className="fv-table">
        <thead><tr><th>Employee</th><th>Type</th><th>Dates</th><th>Status</th></tr></thead>
        <tbody>
          {rows.map(([n, t, d, s, c]) => (
            <tr key={n}><td>{n}</td><td className="muted">{t}</td><td>{d}</td><td><span className={`chip ${c}`}>{s}</span></td></tr>
          ))}
        </tbody>
      </table>
      <div className="fv-balances">
        {[['Casual', 6, 12], ['Sick', 4, 7], ['Earned', 9, 15]].map(([t, a, b]) => (
          <div key={t}><small>{t}</small><b>{a}<span>/{b}</span></b><i><u style={{ width: `${(a / b) * 100}%` }} /></i></div>
        ))}
      </div>
    </FvShell>
  );
}

function PayslipVisual() {
  const earn = [['Basic', '18,000'], ['HRA', '7,200'], ['Special allowance', '4,800'], ['Overtime (9 hrs)', '1,350']];
  const ded = [['Provident fund', '1,800'], ['Professional tax', '200'], ['Advance recovery', '1,000']];
  return (
    <FvShell tone="amber" title="Payslip · November 2026" meta="Karan Mehta · Sales"
      float={{ icon: 'fa-paper-plane', title: 'Payslips sent', sub: '124 employees' }}>
      <div className="fv-slip">
        <div>
          <small>Earnings</small>
          {earn.map(([k, v]) => <p key={k}><span>{k}</span><b>₹{v}</b></p>)}
        </div>
        <div>
          <small>Deductions</small>
          {ded.map(([k, v]) => <p key={k}><span>{k}</span><b>₹{v}</b></p>)}
        </div>
      </div>
      <div className="fv-net"><span>Net pay</span><b>₹28,350</b></div>
    </FvShell>
  );
}

function TasksVisual() {
  const rows = [
    ['Submit GST returns', 'AG', 'Today', 'Ongoing', 'info'],
    ['Shortlist store manager CVs', 'SI', 'Tomorrow', 'To do', 'muted'],
    ['Publish December shift roster', 'KM', '10 Dec', 'Done', 'ok'],
    ['Vendor payment follow-up', 'PN', '8 Dec', 'Overdue', 'bad'],
  ];
  return (
    <FvShell tone="blue" title="My work" meta="4 open tasks"
      float={{ icon: 'fa-brands fa-whatsapp', title: 'Reminder sent', sub: 'WhatsApp · 9:00 AM' }}>
      <ul className="fv-tasks">
        {rows.map(([t, o, d, s, c]) => (
          <li key={t}>
            <span className={`box ${c === 'ok' ? 'done' : ''}`}>{c === 'ok' && <i className="fas fa-check" />}</span>
            <span className="t">{t}<small>Due {d}</small></span>
            <em>{o}</em>
            <span className={`chip ${c}`}>{s}</span>
          </li>
        ))}
      </ul>
    </FvShell>
  );
}

function KpiVisual() {
  const rows = [
    ['Monthly sales', '₹40L', '₹36L', 90],
    ['New customers', '120', '102', 85],
    ['Geofenced site visits', '80', '74', 93, true],
    ['Collections in 30 days', '95%', '88%', 93],
  ];
  return (
    <FvShell tone="rose" title="KPI scorecard · Q4" meta="Sales team"
      float={{ icon: 'fa-user-check', title: 'Manager approved', sub: 'November update' }}>
      <table className="fv-table">
        <thead><tr><th>KPI</th><th>Target</th><th>Actual</th><th>Progress</th></tr></thead>
        <tbody>
          {rows.map(([k, t, a, p, geo]) => (
            <tr key={k}><td>{geo ? <span className="fv-geo"><i className="fas fa-location-dot" />{k}<em>Geofence</em></span> : k}</td><td className="muted">{t}</td><td>{a}</td>
              <td><span className="fv-bar"><u style={{ width: `${p}%` }} className={p >= 90 ? 'hi' : ''} /></span></td></tr>
          ))}
        </tbody>
      </table>
    </FvShell>
  );
}

function HiringVisual() {
  const rows = [
    ['Riya Kapoor', 'Careers page', 'Interview', 'info', 86],
    ['Ananya Rao', 'Referral', 'Offer sent', 'ok', 91],
    ['Mohit Verma', 'Job portal', 'Screened', 'warn', 78],
    ['Dev Malhotra', 'Careers page', 'Applied', 'muted', null],
  ];
  return (
    <FvShell tone="teal" title="Candidates · Store Manager" meta="18 applied"
      float={{ icon: 'fa-file-signature', title: 'Offer accepted', sub: 'Joining form sent' }}>
      <table className="fv-table">
        <thead><tr><th>Candidate</th><th>Source</th><th>Stage</th><th>AI score</th></tr></thead>
        <tbody>
          {rows.map(([n, s, st, c, score]) => (
            <tr key={n}><td><span className="fv-person"><em>{n[0]}</em>{n}</span></td><td className="muted">{s}</td>
              <td><span className={`chip ${c}`}>{st}</span></td><td>{score ? <b className="score">{score}</b> : <span className="muted">—</span>}</td></tr>
          ))}
        </tbody>
      </table>
    </FvShell>
  );
}

function OwnerVisual() {
  const rows = [['Andheri', 42, 45], ['Pune', 31, 34], ['Indore', 18, 20], ['Head office', 26, 27]];
  return (
    <div className="sv sv-owner" aria-hidden="true">
      <div className="sv-head"><b>Branch overview</b><span>Today</span></div>
      {rows.map(([b, p, t]) => (
        <div className="sv-row" key={b}>
          <span>{b}</span>
          <i><u style={{ width: `${(p / t) * 100}%` }} /></i>
          <b>{p}/{t}</b>
        </div>
      ))}
    </div>
  );
}

function EmployeeVisual() {
  return (
    <div className="sv sv-phone" aria-hidden="true">
      <small>Good morning,</small>
      <b className="hi">Sneha</b>
      <div className="sv-clock"><i className="fas fa-fingerprint" /> Clock in · 08:58 AM</div>
      <div className="sv-tiles">
        <div><small>Leave left</small><b>19</b></div>
        <div><small>Payslip</small><b>Nov</b></div>
      </div>
    </div>
  );
}

function Marquee({ items, reverse }) {
  const loop = [...items, ...items];
  return (
    <div className={`mq${reverse ? ' rev' : ''}`}>
      <div className="mq-track">
        {loop.map((t, i) => <span className="mq-chip" key={i} aria-hidden={i >= items.length}><i className="fas fa-circle-check" />{t}</span>)}
      </div>
    </div>
  );
}

export default function HomePage() {
  const navigate = useNavigate();
  const rootRef = useRef(null);
  const scrolled = useScrolled();
  const [menuOpen, setMenuOpen] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  useScrollReveal(rootRef);

  const go = (path) => (e) => { e?.preventDefault?.(); setMenuOpen(false); navigate(path); };
  const closeMenu = () => setMenuOpen(false);

  return (
    <div className="lpx" ref={rootRef}>
      {/* Navigation */}
      <header className={`lx-nav${scrolled ? ' scrolled' : ''}${menuOpen ? ' open' : ''}`}>
        <div className="lx-wrap lx-nav-in">
          <a className="lx-logo" href="/" onClick={go('/')}>
            <img src="/logo.png" alt="" />
            <span>CrewCore</span>
          </a>
          <nav className="lx-links" aria-label="Main">
            <a href="#how" onClick={closeMenu}>How it works</a>
            <a href="#features" onClick={closeMenu}>Features</a>
            <a href="#modules" onClick={closeMenu}>All modules</a>
            <a href="#faq" onClick={closeMenu}>FAQ</a>
            <a href="/erp" onClick={go('/erp')}>ERP <span className="lx-soon">Soon</span></a>
          </nav>
          <div className="lx-nav-cta">
            <button className="lx-btn ghost" onClick={go('/login')}>Sign in</button>
            <button className="lx-btn dark" onClick={go('/signup')}>Register company</button>
          </div>
          <button
            className="lx-burger"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
          >
            <i className={`fas ${menuOpen ? 'fa-xmark' : 'fa-bars'}`} />
          </button>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="lx-hero">
          <div className="lx-hero-bg" aria-hidden="true" />
          <div className="lx-wrap">
            <div className="lx-hero-copy">
              <a className="lx-eyebrow" href="#features">
                <span className="tag">New</span>AI meeting notes and task reminders<i className="fas fa-arrow-right" />
              </a>
              <h1>
                Your team runs the business.
                <span>CrewCore runs the HR.</span>
              </h1>
              <p className="lx-lead">
                Attendance, leave, payroll, tasks and hiring in one connected system,
                with a mobile app for every employee.
              </p>
              <div className="lx-hero-cta">
                <button className="lx-btn dark lg" onClick={go('/signup')}>
                  Register your company <i className="fas fa-arrow-right" />
                </button>
                <a className="lx-btn quiet lg" href="#how">See how it works</a>
              </div>
              <p className="lx-hero-proof">
                {FEATURE_REGISTRY.length}+ modules<span />Web, Android &amp; iOS apps<span />Data isolated per company
              </p>
            </div>
          </div>
          <div className="lx-wrap wide">
            <HeroVisual />
          </div>
        </section>

        {/* Module marquee */}
        <section className="lx-strip">
          <p className="lx-strip-title">Everything your HR team touches, in one place</p>
          <Marquee items={MARQUEE_A} />
          <Marquee items={MARQUEE_B} reverse />
        </section>

        {/* Clients (only when CLIENTS has entries) */}
        {CLIENTS.length > 0 && (
          <section className="lx-sec lx-clients" id="clients">
            <div className="lx-wrap">
              <div className="lx-head reveal">
                <span className="lx-kicker">Our clients</span>
                <h2>Trusted by brands across retail and hospitality</h2>
                <p>From jewellery showrooms to cafés and kitchens, teams run their HR and payroll on CrewCore.</p>
              </div>
            </div>
              {/* Continuous left-to-right logo marquee. The set is repeated so the
                  track is always wider than the screen, then doubled for a seamless loop. */}
              <div className="mq rev lx-logo-mq reveal">
                <div className="mq-track">
                  {[0, 1].flatMap((half) => [0, 1, 2].flatMap((rep) => CLIENTS.map((c) => {
                    const copy = half > 0 || rep > 0;
                    return (
                      <div className="lx-logo-card" key={`${half}-${rep}-${c.name}`} aria-hidden={copy || undefined}>
                        <div className="lx-logo-tile" style={{ background: c.bg || '#fff' }}>
                          <img src={c.logo} alt={copy ? '' : c.name} loading="lazy" />
                        </div>
                        <div className="lx-logo-meta"><b>{c.name}</b>{c.sector && <small>{c.sector}</small>}</div>
                      </div>
                    );
                  })))}
                </div>
              </div>
              <p className="lx-clients-more reveal">
                And trusted by many more growing organisations across India.
              </p>
          </section>
        )}

        {/* Pain vs gain */}
        <section className="lx-sec">
          <div className="lx-wrap">
            <div className="lx-head reveal">
              <span className="lx-kicker">Sound familiar?</span>
              <h2>Is payday still a week of spreadsheets?</h2>
              <p>Most HR teams lose days every month to work a system should be doing.</p>
            </div>
            <div className="lx-compare">
              <div className="lx-cmp before reveal">
                <div className="lx-cmp-tag"><i className="fas fa-face-frown" /> Without CrewCore</div>
                <ul>{PAINS.map((t) => <li key={t}><i className="fas fa-xmark" />{t}</li>)}</ul>
              </div>
              <div className="lx-cmp-arrow" aria-hidden="true"><i className="fas fa-arrow-right" /></div>
              <div className="lx-cmp after reveal" style={{ '--d': '120ms' }}>
                <div className="lx-cmp-tag"><i className="fas fa-face-smile" /> With CrewCore</div>
                <ul>{GAINS.map((t) => <li key={t}><i className="fas fa-check" />{t}</li>)}</ul>
              </div>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section className="lx-sec soft" id="how">
          <div className="lx-wrap">
            <div className="lx-head reveal">
              <span className="lx-kicker">How it works</span>
              <h2>From punch-in to payslip, on its own</h2>
              <p>Five steps. You only step in when something needs a decision.</p>
            </div>
            <ol className="lx-steps">
              {STEPS.map((s, i) => (
                <li className="lx-step reveal" key={s.title} style={{ '--d': `${i * 90}ms` }}>
                  <div className="lx-step-icon"><i className={`fas ${s.icon}`} /><span className="num">0{i + 1}</span></div>
                  <h3>{s.title}</h3>
                  <p>{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Feature rows */}
        <section className="lx-sec" id="features">
          <div className="lx-wrap">
            <div className="lx-head reveal">
              <span className="lx-kicker">Features</span>
              <h2>Everything your HR needs<span className="grad block">in one place</span></h2>
              <p>Real screens, not spreadsheets. Here is what your team will work in every day.</p>
            </div>
            <div className="lx-rows">
              {SHOWCASE.map((f, i) => (
                <div className={`lx-row${i % 2 ? ' flip' : ''}`} key={f.key}>
                  <div className="lx-row-visual reveal"><f.Visual /></div>
                  <div className="lx-row-copy reveal" style={{ '--d': '100ms' }}>
                    <span className={`lx-row-kicker tone-${f.tone}`}><i className={`fas ${f.icon}`} />{f.kicker}</span>
                    <h3>{f.title}</h3>
                    <p>{f.text}</p>
                    <a className="lx-link" href="/signup" onClick={go('/signup')}>{f.link} <i className="fas fa-arrow-right" /></a>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Both sides */}
        <section className="lx-sec soft">
          <div className="lx-wrap">
            <div className="lx-head reveal">
              <span className="lx-kicker">Built for both sides</span>
              <h2>Control for the owner. Clarity for every employee.</h2>
            </div>
            <div className="lx-sides">
              <div className="lx-side owner reveal">
                <div className="lx-side-top">
                  <span className="lx-side-icon"><i className="fas fa-user-tie" /></span>
                  <div><small>For owners &amp; HR</small><h3>See everything, decide fast</h3></div>
                </div>
                <ul>{OWNER_POINTS.map((p) => <li key={p}><i className="fas fa-check" />{p}</li>)}</ul>
                <OwnerVisual />
              </div>
              <div className="lx-side emp reveal" style={{ '--d': '120ms' }}>
                <div className="lx-side-top">
                  <span className="lx-side-icon"><i className="fas fa-mobile-screen" /></span>
                  <div><small>For employees</small><h3>Everything on their phone</h3></div>
                </div>
                <ul>{EMPLOYEE_POINTS.map((p) => <li key={p}><i className="fas fa-check" />{p}</li>)}</ul>
                <EmployeeVisual />
              </div>
            </div>
          </div>
        </section>

        {/* Full module catalog */}
        <section className="lx-sec" id="modules">
          <div className="lx-wrap">
            <div className="lx-head reveal">
              <span className="lx-kicker">All modules</span>
              <h2>{FEATURE_REGISTRY.length}+ modules. Switch on only what you need.</h2>
              <p>One platform for the whole employee lifecycle, no separate tools to wire together.</p>
            </div>
            <div className={`lx-catalog${catalogOpen ? ' open' : ''}`}>
              {FEATURE_CATEGORIES.map((cat) => (
                <div className="lx-cat reveal" key={cat.category}>
                  <div className="lx-cat-head">
                    <span className="lx-cat-icon"><i className={`fas ${cat.icon}`} /></span>
                    <div><h3>{cat.category} <span>{cat.items.length}</span></h3><p>{cat.blurb}</p></div>
                  </div>
                  <ul>
                    {cat.items.map((item) => (
                      <li key={item.key}><i className={`fas ${FEATURE_ICONS[item.key] || 'fa-check'}`} />{item.name}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <div className="lx-center">
              <button className="lx-btn outline" onClick={() => setCatalogOpen((o) => !o)} aria-expanded={catalogOpen}>
                {catalogOpen ? 'Show less' : `See all ${FEATURE_REGISTRY.length} modules`}
                <i className={`fas fa-chevron-${catalogOpen ? 'up' : 'down'}`} />
              </button>
            </div>
          </div>
        </section>

        {/* Mobile app */}
        <section className="lx-sec">
          <div className="lx-wrap">
            <div className="lx-app reveal">
              <div className="lx-app-copy">
                <span className="lx-kicker light">Mobile app</span>
                <h2>Take CrewCore with you</h2>
                <p>Clock in, check payslips and manage leave on the go. Free on Google Play and the App Store.</p>
                <div className="lx-stores">
                  <a className="lx-play" href={PLAY_URL} target="_blank" rel="noopener noreferrer">
                    <i className="fab fa-google-play" />
                    <span><small>GET IT ON</small>Google Play</span>
                  </a>
                  <a className="lx-play" href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
                    <i className="fab fa-apple" />
                    <span><small>Download on the</small>App Store</span>
                  </a>
                </div>
              </div>
              <div className="lx-app-qrs">
                <a className="lx-app-qr" href={PLAY_URL} target="_blank" rel="noopener noreferrer">
                  <QRCodeSVG value={PLAY_URL} size={120} bgColor="#ffffff" fgColor="#1E1B4B" level="M" />
                  <small><i className="fab fa-android" /> Android</small>
                </a>
                <a className="lx-app-qr" href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
                  <QRCodeSVG value={APP_STORE_URL} size={120} bgColor="#ffffff" fgColor="#1E1B4B" level="M" />
                  <small><i className="fab fa-apple" /> iPhone</small>
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section className="lx-sec soft" id="faq">
          <div className="lx-wrap lx-faq-grid">
            <div className="lx-head left reveal">
              <span className="lx-kicker">FAQ</span>
              <h2>Questions owners ask first</h2>
              <p>Something else on your mind? Write to us and a real person will reply.</p>
              <a className="lx-link" href={`mailto:${SUPPORT_EMAIL}`}><i className="fas fa-envelope" /> {SUPPORT_EMAIL}</a>
            </div>
            <div className="lx-faq reveal">
              {FAQS.map((f, i) => (
                <details key={f.q} open={i === 0}>
                  <summary>{f.q}<i className="fas fa-plus" /></summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section className="lx-sec">
          <div className="lx-wrap">
            <div className="lx-cta reveal">
              <div className="lx-cta-glow" aria-hidden="true" />
              <h2>Spend payday on your business,<br />not your spreadsheets.</h2>
              <p>Register your company and set up in minutes.</p>
              <div className="lx-hero-cta center">
                <button className="lx-btn white lg shine" onClick={go('/signup')}>Register your company <i className="fas fa-arrow-right" /></button>
                <button className="lx-btn glass lg" onClick={go('/login')}>Sign in</button>
              </div>
            </div>
            <a className="lx-erp reveal" href="/erp" onClick={go('/erp')}>
              <span className="lx-soon">Coming soon</span>
              <span><b>CrewCore ERP</b> Inventory, purchase, GST invoicing, accounts and CRM, connected to your HR and payroll.</span>
              <i className="fas fa-arrow-right" />
            </a>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="lx-footer">
        <div className="lx-wrap">
          <div className="lx-trust">
            <span><i className="fas fa-shield-halved" />Data isolated per company</span>
            <span><i className="fas fa-user-lock" />Role-based access</span>
            <span><i className="fas fa-cloud" />Cloud hosted</span>
            <span><i className="fas fa-headset" />Email support</span>
          </div>
          <div className="lx-foot-grid">
            <div className="lx-foot-brand">
              <a className="lx-logo" href="/" onClick={go('/')}><img src="/logo.png" alt="" /><span>CrewCore</span></a>
              <p>HR, payroll, tasks and performance for growing Indian businesses.</p>
              <div className="lx-stores">
                <a className="lx-play sm" href={PLAY_URL} target="_blank" rel="noopener noreferrer">
                  <i className="fab fa-google-play" /><span><small>GET IT ON</small>Google Play</span>
                </a>
                <a className="lx-play sm" href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
                  <i className="fab fa-apple" /><span><small>Download on the</small>App Store</span>
                </a>
              </div>
            </div>
            <div>
              <h4>Product</h4>
              <ul>
                <li><a href="#how">How it works</a></li>
                <li><a href="#features">Features</a></li>
                <li><a href="#modules">All modules</a></li>
                <li><a href="/erp" onClick={go('/erp')}>ERP (coming soon)</a></li>
              </ul>
            </div>
            <div>
              <h4>Company</h4>
              <ul>
                <li><a href="/privacy" onClick={go('/privacy')}>Privacy policy</a></li>
                <li><a href={`mailto:${SUPPORT_EMAIL}`}>Contact</a></li>
              </ul>
            </div>
            <div>
              <h4>Get started</h4>
              <ul>
                <li><a href="/signup" onClick={go('/signup')}>Register company</a></li>
                <li><a href="/login" onClick={go('/login')}>Sign in</a></li>
                <li><a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a></li>
              </ul>
            </div>
          </div>
          <div className="lx-foot-bottom">
            <p>&copy; {new Date().getFullYear()} CrewCore. All rights reserved.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
