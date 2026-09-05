const demoMembers = [
  { name: 'Alex Kim', initials: 'AK', focus: 'Product + API', points: 13, hours: 28, available: 40, color: 'red' },
  { name: 'Maya Jones', initials: 'MJ', focus: 'Frontend systems', points: 9, hours: 24, available: 32, color: 'gold' },
  { name: 'Ravi Shah', initials: 'RS', focus: 'Data + platform', points: 8, hours: 22, available: 32, color: 'blue' },
  { name: 'Sam Lee', initials: 'SL', focus: 'Quality + release', points: 4, hours: 17, available: 24, color: 'green' },
];

const rows = document.querySelector('#member-rows');
const renderMembers = () => {
  rows.innerHTML = demoMembers.map((member) => {
    const utilization = Math.round((member.hours / member.available) * 100);
    return `<div class="member-row"><div class="person"><i class="person-avatar ${member.color}">${member.initials}</i>${member.name}</div><span class="focus">${member.focus}</span><div class="progress-wrap"><div class="progress"><b style="width:${Math.min(utilization, 100)}%"></b></div><span class="util">${utilization}%</span></div><span>${member.points} pts</span><span class="chevron">→</span></div>`;
  }).join('');
};

const scrollButtons = document.querySelectorAll('[data-scroll]');
scrollButtons.forEach((button) => button.addEventListener('click', () => document.querySelector(button.dataset.scroll)?.scrollIntoView({ behavior: 'smooth' })));

document.querySelector('#refresh-summary').addEventListener('click', (event) => {
  const button = event.currentTarget;
  button.textContent = '…';
  window.setTimeout(() => { button.textContent = '↻'; }, 500);
});

document.querySelector('#add-member').addEventListener('click', () => {
  const name = 'Taylor Wu';
  demoMembers.push({ name, initials: 'TW', focus: 'New contributor', points: 0, hours: 0, available: 40, color: 'gold' });
  document.querySelector('#member-count').textContent = demoMembers.length;
  renderMembers();
  document.querySelector('#add-member').textContent = 'Member added';
});

document.querySelector('#worklog-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const points = Number(form.get('story_points')) || 0;
  const hours = Number(form.get('hours_worked')) || 0;
  const message = document.querySelector('#form-message');
  message.textContent = `Logged “${form.get('title')}” · ${points} points · ${hours} hours`;
  event.currentTarget.reset();
  document.querySelector('#points-done').textContent = Number(document.querySelector('#points-done').textContent) + points;
  renderMembers();
});

renderMembers();
