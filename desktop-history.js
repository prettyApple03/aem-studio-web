const caseLabels = {panel: '구속 일축재하 패널', wall: '횡력 벽체'};
const dateFormat = new Intl.DateTimeFormat('ko-KR', {dateStyle: 'medium', timeStyle: 'short'});

function runRow(run) {
  const row = document.createElement('li');
  const info = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = caseLabels[run.case] ?? 'AEM 해석';
  const details = document.createElement('span');
  const completed = new Date(run.completed);
  const mesh = Number.isInteger(run.mesh) ? `재생 ${run.mesh} × ${run.mesh}` : '';
  const ratios = Array.isArray(run.ratios) && run.ratios.length
    ? `ν ${run.ratios.map(value => String(value)).join(', ')}` : '';
  details.textContent = [Number.isNaN(completed.valueOf()) ? '' : dateFormat.format(completed), mesh, ratios]
    .filter(Boolean).join(' · ');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button secondary small';
  button.dataset.run = run.id;
  button.textContent = '결과 열기';
  button.setAttribute('aria-label', `${title.textContent} 결과 열기 · ${details.textContent}`);
  info.append(title, details);
  row.append(info, button);
  return row;
}

export function connectHistory({api, openRun, newRun}) {
  const dialog = document.querySelector('#history-dialog');
  const launcher = document.querySelector('#history-open');
  const list = document.querySelector('#history-list');
  const message = document.querySelector('#history-message');
  const emptyAction = document.querySelector('#history-new');
  let request = 0;

  function showMessage(text, failed = false) {
    message.textContent = text;
    message.hidden = !text;
    message.classList.toggle('history-error', failed);
  }

  launcher.hidden = false;
  launcher.addEventListener('click', async () => {
    const revision = ++request;
    list.replaceChildren();
    list.setAttribute('aria-busy', 'true');
    emptyAction.hidden = true;
    showMessage('저장된 해석을 찾는 중…');
    dialog.showModal();
    try {
      const {runs} = await api('history');
      if (revision !== request) return;
      list.replaceChildren(...runs.map(runRow));
      emptyAction.hidden = runs.length !== 0;
      showMessage(runs.length ? '' : '아직 완료된 해석이 없습니다. 빠른 예제로 첫 해석을 시작해 보세요.');
    } catch (error) {
      if (revision === request) showMessage(`해석 목록을 읽지 못했습니다. ${error.message}`, true);
    } finally {
      if (revision === request) list.removeAttribute('aria-busy');
    }
  });
  dialog.addEventListener('close', () => { ++request; });
  emptyAction.addEventListener('click', () => {
    dialog.close();
    newRun();
  });
  list.addEventListener('click', async event => {
    const button = event.target.closest('button[data-run]');
    if (!button || list.hasAttribute('aria-busy')) return;
    const revision = ++request;
    list.setAttribute('aria-busy', 'true');
    button.textContent = '여는 중…';
    showMessage('');
    try {
      const job = await api(`history/${encodeURIComponent(button.dataset.run)}`);
      if (revision !== request) return;
      openRun(job);
      dialog.close();
    } catch (error) {
      if (revision === request) showMessage(`이 결과를 열지 못했습니다. ${error.message}`, true);
    } finally {
      if (revision === request) list.removeAttribute('aria-busy');
      button.textContent = '결과 열기';
    }
  });
}
