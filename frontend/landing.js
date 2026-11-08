if (new URLSearchParams(location.hash.slice(1)).has('arc-email'))
  location.replace(`/login${location.hash}`);
try {
  if (localStorage.getItem('aas_token')) location.replace('/app');
} catch {
  /* hardened browser */
}

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const featureDisclosureQuery = matchMedia('(max-width: 700px)');
const featureDisclosures = [...document.querySelectorAll('.feature-group')];
const setFeatureDisclosureMode = () => {
  featureDisclosures.forEach((group) => {
    group.open = !featureDisclosureQuery.matches;
  });
};
setFeatureDisclosureMode();
featureDisclosureQuery.addEventListener('change', setFeatureDisclosureMode);
const menuToggle = document.querySelector('.menu-toggle');
const siteNav = document.querySelector('#site-nav');
const closeMenu = (restoreFocus = false) => {
  if (!menuToggle || !siteNav) return;
  menuToggle.setAttribute('aria-expanded', 'false');
  menuToggle.setAttribute('aria-label', 'Open navigation');
  siteNav.removeAttribute('data-open');
  if (restoreFocus) menuToggle.focus();
};
menuToggle?.addEventListener('click', () => {
  const open = menuToggle.getAttribute('aria-expanded') !== 'true';
  menuToggle.setAttribute('aria-expanded', String(open));
  menuToggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  if (open) siteNav.setAttribute('data-open', 'true');
  else siteNav.removeAttribute('data-open');
});
siteNav?.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => closeMenu()));
addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menuToggle?.getAttribute('aria-expanded') === 'true')
    closeMenu(true);
});
addEventListener('resize', () => {
  if (innerWidth > 1140) closeMenu();
});
document.querySelectorAll('a[href^="#"]').forEach((link) =>
  link.addEventListener('click', (event) => {
    const target = document.querySelector(link.hash);
    if (!target) return;
    event.preventDefault();
    if (location.hash !== link.hash) history.pushState(null, '', link.hash);
    if (!target.hasAttribute('tabindex')) {
      target.setAttribute('tabindex', '-1');
      target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true });
    }
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
  }),
);

const observer = new IntersectionObserver(
  (entries) =>
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add('visible');
        observer.unobserve(entry.target);
      }
    }),
  { threshold: 0.12 },
);
document.querySelectorAll('.reveal').forEach((element) => observer.observe(element));

const reasons = [
  'Asha has the strongest recorded payments history and protected focus time.',
  'Mateo combines analytics skill with related frontend delivery and available capacity.',
  'Nia has the strongest event-systems evidence; planned leave is already deducted.',
];
const stories = [...document.querySelectorAll('.demo-story')];
let active = 0;
const storyRotationToggle = document.querySelector('.demo-rotation-toggle');
let storyRotationTimer = null;
const setStoryRotation = (playing) => {
  clearInterval(storyRotationTimer);
  storyRotationTimer = null;
  if (playing && stories.length > 1) {
    storyRotationTimer = setInterval(() => {
      stories[active].classList.remove('active');
      active = (active + 1) % stories.length;
      stories[active].classList.add('active');
      document.querySelector('#demo-reason').textContent = reasons[active];
    }, 3000);
  }
  storyRotationToggle?.setAttribute('aria-pressed', String(Boolean(storyRotationTimer)));
  if (storyRotationToggle) {
    storyRotationToggle.textContent = storyRotationTimer ? 'Pause rotation' : 'Play rotation';
    storyRotationToggle.setAttribute(
      'aria-label',
      storyRotationTimer ? 'Pause rotation of stories' : 'Play rotation of stories',
    );
  }
};
setStoryRotation(!reduced);
storyRotationToggle?.addEventListener('click', () => setStoryRotation(!storyRotationTimer));

const film = document.querySelector('.film-player');
const filmButtons = [...document.querySelectorAll('[data-film-step]')];
const filmToggle = document.querySelector('.film-toggle');
const filmScenes = [
  [
    'SPRINT SIGNAL',
    'Planned leave changed the available hours.',
    'Arc notices a capacity risk, explains the evidence and prepares safer options for a lead to review.',
  ],
  [
    'EVIDENCE REVIEW',
    'The warning is tied to facts you can inspect.',
    'Every recommendation keeps its source visible: capacity, dependencies, related work and declared skills.',
  ],
  [
    'HUMAN DECISION',
    'Compare safer paths before changing the sprint.',
    'Arc prepares exact options and their trade-offs. A lead edits, rejects or approves the final change.',
  ],
];
let filmStep = 0;
let filmPaused = reduced;
const enableTabKeys = (buttons) => {
  buttons.forEach((button) => {
    button.tabIndex = button.getAttribute('aria-selected') === 'true' ? 0 : -1;
    button.addEventListener('keydown', (event) => {
      const visible = buttons.filter((item) => !item.hidden);
      const index = visible.indexOf(button);
      let next = index;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown')
        next = (index + 1) % visible.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
        next = (index - 1 + visible.length) % visible.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = visible.length - 1;
      else return;
      event.preventDefault();
      visible[next].focus();
      visible[next].click();
    });
  });
};
enableTabKeys(filmButtons);
if (filmToggle && reduced) {
  filmToggle.textContent = 'Play walkthrough';
  filmToggle.setAttribute('aria-pressed', 'true');
}
const showFilmStep = (step) => {
  filmStep = Number(step);
  film.dataset.filmScene = String(filmStep);
  filmButtons.forEach((button, index) => {
    const selected = index === filmStep;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  });
  document.querySelector('#film-kicker').textContent = filmScenes[filmStep][0];
  document.querySelector('#film-heading').textContent = filmScenes[filmStep][1];
  document.querySelector('#film-description').textContent = filmScenes[filmStep][2];
};
filmButtons.forEach((button) =>
  button.addEventListener('click', () => {
    showFilmStep(button.dataset.filmStep);
    filmPaused = true;
    filmToggle.textContent = 'Play walkthrough';
    filmToggle.setAttribute('aria-pressed', 'true');
  }),
);
filmToggle?.addEventListener('click', () => {
  filmPaused = !filmPaused;
  filmToggle.textContent = filmPaused ? 'Play walkthrough' : 'Pause walkthrough';
  filmToggle.setAttribute('aria-pressed', String(filmPaused));
});
if (film)
  setInterval(() => {
    if (!filmPaused) showFilmStep((filmStep + 1) % filmScenes.length);
  }, 4800);

const showcases = {
  plan: [
    'AI PLANNING',
    'A credible plan in minutes.',
    'Review evidence, compare backup owners and protect capacity before committing.',
    ['Explainable owner fit', 'Capacity and leave-aware', 'Editable before approval'],
    [
      'RECOMMENDATION',
      'Assign checkout recovery to Asha',
      'Payments · 4 related stories · 68% load',
      'BACKUP OWNER',
      'Grace · good skill match',
      '✓ Capacity remains healthy',
    ],
  ],
  actions: [
    'NATURAL-LANGUAGE ACTIONS',
    'Describe the outcome. Review the exact change.',
    'Ask Arc to prepare an assignment or backlog story, inspect every field, then decide whether to apply it.',
    [
      'Grounded in real stories and people',
      'Exact before-and-after review',
      'Nothing changes without approval',
    ],
    [
      'CHANGE PROPOSAL',
      'Give ATL-204 to Asha Rao',
      'Verified story · verified teammate · capacity checked',
      'REVIEW BEFORE APPLYING',
      'Story owner: Asha Rao',
      '✓ Human approval required',
    ],
  ],
  risk: [
    'PREDICTIVE RISK RADAR',
    'See likely slippage before the sprint review.',
    'Arc replays your team’s real delivery days, then connects the forecast to blocked, unowned and running-long stories.',
    [
      'Monte Carlo delivery replay',
      'Evidence behind every warning',
      'Reviewable intervention options',
    ],
    [
      'EARLY WARNING',
      'Checkout recovery may slip',
      '38% on time · 2 unfinished dependencies',
      'EVIDENCE',
      '18 delivery days replayed 2,000 times',
      '✓ Test an intervention safely',
    ],
  ],
  rescue: [
    'AI SPRINT RESCUE',
    'Compare recovery paths before changing the sprint.',
    'When risk rises, Arc prepares three evidence-backed options: rebalance ownership, reduce scope or split risky work.',
    [
      'Trade-offs shown side by side',
      'Projected capacity and scope impact',
      'Every change separately approved',
    ],
    [
      'RECOVERY OPTIONS',
      'Keep scope: rebalance owners',
      'Capacity and relevant-work evidence refreshed',
      'ALTERNATIVES',
      'Reduce 5 pts · split checkout recovery',
      '✓ Prepared only · nothing applied',
    ],
  ],
  meetings: [
    'MEETING INTELLIGENCE',
    'Leave with decisions, follow-ups and clean draft work.',
    'Arc separates explicit outcomes from discussion, detects existing backlog work and keeps private 1-on-1 boundaries intact.',
    [
      'Decisions and follow-ups extracted',
      'Duplicate work detected',
      'Private notes stay out of team stories',
    ],
    [
      'MEETING REVIEW',
      'Decision: retry policy approved',
      'Follow-up: confirm limits with Support',
      'DRAFT STORY',
      'Retry failed webhooks · 3 pts',
      '✓ Nothing added until reviewed',
    ],
  ],
  memory: [
    'DECISION MEMORY',
    'Keep the why beside the work.',
    'Approved meeting outcomes become searchable project memory and reappear when a future story matches the decision context.',
    [
      'Only reviewed outcomes are saved',
      'Relevant decisions appear on stories',
      'Private 1-on-1 notes cannot be published',
    ],
    [
      'RELEVANT DECISION',
      'Retry checkout failures three times',
      'Recorded from Support refinement · reviewed by Ada',
      'WHY THIS STORY EXISTS',
      'Matches checkout recovery context',
      '✓ Shared intentionally',
    ],
  ],
  goals: [
    'GOAL-ALIGNMENT INTELLIGENCE',
    'Know why each story belongs before committing.',
    'Arc compares proposed points with the sprint goal and approved decision constraints, then explains every match and review flag.',
    [
      'Aligned points made visible',
      'Possible policy conflicts surfaced',
      'Scrum master keeps strategic authority',
    ],
    [
      'SPRINT GOAL',
      'Stabilize checkout payments',
      '72% of proposed points match goal context',
      'DECISION REVIEW',
      'Rollback support required before release',
      '✓ Evidence, not an automatic verdict',
    ],
  ],
  sustainability: [
    'WORKLOAD SUSTAINABILITY',
    'Fix allocation patterns without scoring people.',
    'Arc distinguishes a single busy sprint from repeated overload, fragmented work and concentrated maintenance ownership.',
    [
      'Multi-sprint pressure patterns',
      'Context-switch and maintenance signals',
      'No burnout or performance scores',
    ],
    [
      'ALLOCATION REVIEW',
      'Four workstreams across six stories',
      'Repeated pressure in 2 completed sprints',
      'HEALTHIER OPTION',
      'Rotate maintenance · reduce parallel work',
      '✓ Evidence about work, never mood',
    ],
  ],
  growth: [
    'SKILL-GROWTH PLANNING',
    'Turn delivery into capability growth.',
    'Arc identifies single-owner knowledge and recommends a pairing candidate only when related delivery evidence and healthy capacity exist.',
    [
      'Single-owner risk detection',
      'Evidence-backed pairing candidates',
      'No random stretch assignments',
    ],
    [
      'KNOWLEDGE RISK',
      'Payments has one recorded owner',
      'Asha · current expert and accountable owner',
      'PAIRING PATH',
      'Grace · 3 related stories · 55% load',
      '✓ Grow capability without gambling delivery',
    ],
  ],
  stakeholder: [
    'STAKEHOLDER QUESTION INTELLIGENCE',
    'Answer leadership with evidence, not status theatre.',
    'Ask what could delay a release or which epic needs attention. Arc answers from forecasts, approved decisions, risks and cited stories.',
    [
      'Business-facing concise answers',
      'Citations back to underlying work',
      'No invented impact or certainty',
    ],
    [
      'LEADERSHIP QUESTION',
      'What could delay the release?',
      'Checkout recovery is blocked · 38% on-time chance',
      'SOURCES',
      'Payments epic · ATL-204 · approved retry decision',
      '✓ Every claim traceable',
    ],
  ],
  release: [
    'RELEASE-READINESS INTELLIGENCE',
    'A traceable go/no-go review—not an AI launch button.',
    'Arc combines forecast, dependencies, epic completion, approved decisions and operational evidence into one release review.',
    [
      'Hard blockers separated from missing evidence',
      'Every check links to its source',
      'AI cannot approve or deploy',
    ],
    [
      'RELEASE REVIEW',
      'Blockers found',
      '38% on time · 2 unfinished dependencies',
      'EVIDENCE NEEDED',
      'Rollback decision · Sentry visibility',
      '✓ Authorized human owns go/no-go',
    ],
  ],
  incident: [
    'INCIDENT-TO-LEARNING INTELLIGENCE',
    'Connect production incidents to the work and decisions behind them.',
    'Sentry alerts arrive with related stories, prior decisions and a blameless review outline—before any follow-up enters the backlog.',
    [
      'Related work and decisions linked',
      'Blameless review questions prepared',
      'No automatic blame or backlog changes',
    ],
    [
      'SENTRY INCIDENT',
      'Partial refunds returning 500s',
      'Related: refund recovery · retry decision',
      'LEARNING REVIEW',
      'Detection gap · recovery evidence · smallest follow-up',
      '✓ Review first, create work deliberately',
    ],
  ],
  dependencies: [
    'DEPENDENCY INTELLIGENCE',
    'Find missing links before they become blockers.',
    'Arc reads explicit “requires,” “waits on” and “after” language, proposes the strongest matching story and shows downstream impact.',
    [
      'Explicit language, not invented relationships',
      'Critical-path impact explained',
      'Graph changes require human review',
    ],
    [
      'MISSING LINK',
      'Checkout UI waits on gateway contract',
      'Matched story: payment gateway contract',
      'CRITICAL PATH',
      'Linking places 3 stories downstream',
      '✓ Proposed only · graph unchanged',
    ],
  ],
  acceptance: [
    'ACCEPTANCE-QUALITY INTELLIGENCE',
    'Make “done” testable before work starts.',
    'Arc identifies missing or ambiguous criteria and proposes story-specific happy paths, failure cases and boundaries for review.',
    [
      'Ambiguity and testability review',
      'Edge-case criteria proposed',
      'Scope never rewritten silently',
    ],
    [
      'QUALITY REVIEW',
      '“Works correctly” is not testable',
      'Missing timeout and duplicate-request behavior',
      'PROPOSED CRITERIA',
      'Retry exactly 3 times · preserve idempotency',
      '✓ Select, edit and confirm before saving',
    ],
  ],
  calibration: [
    'PLANNING-CONFIDENCE CALIBRATION',
    'Make AI confidence earn its meaning.',
    'Arc compares high, medium and low-confidence planning suggestions with human corrections and later sprint outcomes, exposing where its evidence needs work.',
    [
      'Human edits tracked by confidence band',
      'Closed-sprint outcomes provide a second check',
      'System learning, never an employee score',
    ],
    [
      'CALIBRATION REVIEW',
      'High confidence · 86% kept unchanged',
      'Medium confidence · 58% kept unchanged',
      'OUTCOME CHECK',
      '12 completed · 2 carried · 1 resized',
      '✓ Improve evidence, never rank people',
    ],
  ],
  reviewstory: [
    'SPRINT-REVIEW STORYTELLING',
    'Turn verified outcomes into a clear demo narrative.',
    'Arc prepares editable talking points from the sprint goal and delivered stories, with links back to every underlying outcome.',
    [
      'Verified outcomes only',
      'Editable demo flow and talking points',
      'Nothing sent or presented automatically',
    ],
    [
      'SPRINT REVIEW',
      'Goal: stabilize checkout payments',
      'Delivered: 6 stories · 24 points',
      'DEMO FLOW',
      'Recovery · idempotency · operational visibility',
      '✓ Every talking point links to delivered work',
    ],
  ],
  one: [
    'ONE-ON-ONES',
    'A better conversation starts prepared.',
    'Bring goals, recognition, recent work and follow-ups into a private shared agenda.',
    ['Private manager preparation', 'Shared agenda and timer', 'Goals that carry forward'],
    [
      'TODAY’S AGENDA',
      'Growth toward staff engineer',
      'Goal updated 3 days ago · 2 follow-ups',
      'RECENT SIGNAL',
      'Checkout launch recognized',
      '✓ Notes remain private',
    ],
  ],
  manager: [
    'MANAGER HUB',
    'The conversations needing you, together.',
    'Coordinate announcements, recognition, events, leave and team attention from one place.',
    ['Targeted announcements', 'Recognition and leave', 'Events with conflict checks'],
    [
      'TEAM UPDATE',
      'Quarterly priorities',
      'Published to Engineering · 18 readers',
      'NEEDS ATTENTION',
      'Review two leave requests',
      '✓ One clear manager queue',
    ],
  ],
  time: [
    'TIME ENTRY',
    'A clean week without spreadsheet archaeology.',
    'Record, submit, review and export organizational time without exposing private journals.',
    ['Weekly entry grid', 'Version-safe approvals', 'CSV exports for operations'],
    [
      'THIS WEEK',
      '37.5 hours recorded',
      'Mon–Fri · ready for review',
      'APPROVAL',
      'Submit weekly time',
      '✓ Corrections stay traceable',
    ],
  ],
};
const showcaseButtons = [...document.querySelectorAll('[data-showcase]')];
showcaseButtons.forEach((button) => button.setAttribute('aria-controls', 'showcase-panel'));
enableTabKeys(showcaseButtons);
showcaseButtons.forEach((button) =>
  button.addEventListener('click', () => {
    showcaseButtons.forEach((item) => {
      const selected = item === button;
      item.classList.toggle('active', selected);
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
    });
    const data = showcases[button.dataset.showcase];
    document.querySelector('#showcase-kicker').textContent = data[0];
    document.querySelector('#showcase-heading').textContent = data[1];
    document.querySelector('#showcase-copy').textContent = data[2];
    document.querySelector('#showcase-list').innerHTML = data[3]
      .map((item) => `<li>${item}</li>`)
      .join('');
    const cards = document.querySelectorAll('.walkthrough article');
    cards[0].querySelector('small').textContent = data[4][0];
    cards[0].querySelector('h4').textContent = data[4][1];
    cards[0].querySelector('p').textContent = data[4][2];
    cards[1].querySelector('small').textContent = data[4][3];
    cards[1].querySelector('h4').textContent = data[4][4];
    document.querySelector('.walkthrough .toast').textContent = data[4][5];
  }),
);

const showcaseGroups = [...document.querySelectorAll('[data-showcase-group]')];
const selectShowcaseGroup = (group, selectFirst = true) => {
  showcaseGroups.forEach((button) =>
    button.classList.toggle('active', button.dataset.showcaseGroup === group),
  );
  const visible = showcaseButtons.filter((button) => {
    const matches = button.dataset.group === group;
    button.hidden = !matches;
    return matches;
  });
  if (selectFirst) visible[0]?.click();
};
showcaseGroups.forEach((button) =>
  button.addEventListener('click', () => selectShowcaseGroup(button.dataset.showcaseGroup)),
);

document.querySelectorAll('[data-demo-target]').forEach((button) =>
  button.addEventListener('click', () => {
    const target = document.querySelector(`[data-showcase="${button.dataset.demoTarget}"]`);
    if (!target) return;
    selectShowcaseGroup(target.dataset.group, false);
    target.click();
    document.querySelector('.showcase')?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
  }),
);
