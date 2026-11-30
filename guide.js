// Marks the section on screen in the contents column.
const links = [...document.querySelectorAll('.guide-toc a')];
const targets = links.map(link => document.getElementById(link.hash.slice(1))).filter(Boolean);
let frame = 0;
function mark() {
  frame = 0;
  const line = innerHeight * .3;
  let current = targets[0];
  for (const target of targets) if (target.getBoundingClientRect().top <= line) current = target;
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) current = targets[targets.length - 1];
  for (const link of links) {
    const on = link.hash === '#' + current.id;
    link.classList.toggle('current', on);
    if (on) link.setAttribute('aria-current', 'true'); else link.removeAttribute('aria-current');
  }
}
addEventListener('scroll', () => { frame ||= requestAnimationFrame(mark); }, {passive: true});
addEventListener('resize', () => { frame ||= requestAnimationFrame(mark); });
mark();
