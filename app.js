const LETTERS = 'ABCDEFGHIJKLMNÑOPQRSTUVWXYZ'.split('');
const HARD_LETTERS = new Set(['K', 'Q', 'W', 'X', 'Y', 'Z']);
const STORAGE_KEY = 'stop-multiplayer-v1';
const OFFLINE_GAME_KEY = 'stop-offline-game-v1';
const DEFAULT_CATEGORIES = ['Nombre', 'Apellido', 'Ciudad o país', 'Animal', 'Fruta o comida', 'Cosa', 'Color', 'Profesión'];
const SCORE_PRESETS = [0, 50, 100, 200];
const SCREEN_HEADINGS = {
  setup: '#setup-title',
  lobby: '#lobby-title',
  play: '#play-title',
  score: '#score-title',
  summary: '#summary-title'
};

const state = {
  name: '',
  categories: DEFAULT_CATEGORIES.map((name, index) => ({ id: `c${index + 1}`, name, active: true })),
  enabledLetters: [...LETTERS],
  timerSeconds: 0,
  soundEnabled: true,
  room: null,
  roomId: null,
  roomCode: '',
  players: [],
  answers: [],
  onlineIds: [],
  currentScreen: 'setup'
};

let toastTimer = null;
let saveTimer = null;
let answerSaveTimer = null;
let roomRefreshTimer = null;
let roomRefreshInProgress = false;
let roomRefreshQueued = false;
let audioContext = null;
let timerInterval = null;
let timerDeadline = null;
let modalConfirmCallback = null;
let modalCancelCallback = null;
let applyingSuggestions = false;
let pendingAnswerSave = Promise.resolve();
let pendingScoreWrites = Promise.resolve();
let answerDraftRoomId = null;
let answerDraftRound = null;
const answerDrafts = new Map();

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

function registerOfflineSupport() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register(new URL('service-worker.js', document.baseURI))
    .catch((error) => {
      console.error('No se pudo preparar el modo sin conexión.', error);
      showToast('No se pudo instalar el acceso sin conexión. Puedes jugar mientras esta página siga abierta.');
    });
}

function normalizeText(value) {
  return String(value ?? '').trim().toLocaleLowerCase('es')
    .normalize('NFD')
    .replace(/n\u0303/g, 'ñ')
    .replace(/[\u0300-\u036f]/g, '');
}

function normalizeInitial(value) {
  return [...normalizeText(value)][0]?.toLocaleUpperCase('es') || '';
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, 3500);
}

function setMessage(selector, message) {
  $(selector).textContent = message;
}

function setConnectionStatus(message, kind = '') {
  const status = $('#connection-status');
  status.textContent = message;
  status.classList.toggle('is-connected', kind === 'connected');
  status.classList.toggle('is-error', kind === 'error');
}

function saveLocalState() {
  window.clearTimeout(saveTimer);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      name: state.name,
      categories: state.categories,
      enabledLetters: state.enabledLetters,
      timerSeconds: state.timerSeconds,
      soundEnabled: state.soundEnabled,
      roomId: state.roomId,
      roomCode: state.roomCode,
      offlineGame: getOfflineGame(),
      currentScreen: state.currentScreen
    }));
  } catch (error) {
    console.error('No se pudo guardar la configuración local.', error);
    showToast('El navegador no pudo guardar los cambios en este dispositivo.');
  }
}

function scheduleLocalSave() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveLocalState, 250);
}

function loadLocalState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return;
    const data = JSON.parse(saved);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('Estado guardado inválido.');

    state.name = typeof data.name === 'string' ? data.name.slice(0, 24) : '';
    if (Array.isArray(data.categories)) {
      const categories = data.categories
        .filter((category) => category && typeof category.name === 'string')
        .map((category, index) => ({
          id: String(category.id || `saved-${index}`),
          name: category.name.trim().slice(0, 28),
          active: Boolean(category.active)
        }));
      if (categories.length) state.categories = categories;
    }
    state.enabledLetters = Array.isArray(data.enabledLetters)
      ? [...new Set(data.enabledLetters.filter((letter) => LETTERS.includes(letter)))]
      : [...LETTERS];
    state.timerSeconds = Number.isInteger(data.timerSeconds) ? Math.max(0, Math.min(600, data.timerSeconds)) : 0;
    state.soundEnabled = data.soundEnabled !== false;
    state.roomId = typeof data.roomId === 'string' ? data.roomId : null;
    state.roomCode = typeof data.roomCode === 'string' ? data.roomCode : '';
    if (data.offlineGame?.room?.offline && Array.isArray(data.offlineGame.players) && Array.isArray(data.offlineGame.answers)) {
      state.room = data.offlineGame.room;
      state.players = data.offlineGame.players;
      state.answers = data.offlineGame.answers;
      state.roomId = state.room.id;
      state.roomCode = state.room.code;
    }
  } catch (error) {
    console.error('No se pudo leer la configuración local.', error);
    showToast('La configuración guardada está dañada; iniciaremos una nueva.');
    localStorage.removeItem(STORAGE_KEY);
  }
}

function loadOfflineGame() {
  try {
    const saved = localStorage.getItem(OFFLINE_GAME_KEY);
    if (!saved) return;
    const game = JSON.parse(saved);
    if (!game?.room?.offline || !Array.isArray(game.players) || !Array.isArray(game.answers)) {
      throw new TypeError('Partida individual guardada inválida.');
    }
    state.room = game.room;
    state.players = game.players;
    state.answers = game.answers;
    state.roomId = game.room.id;
    state.roomCode = game.room.code;
  } catch (error) {
    console.error('No se pudo recuperar la partida individual.', error);
    showToast('La partida individual guardada está dañada y no se pudo recuperar.');
    localStorage.removeItem(OFFLINE_GAME_KEY);
  }
}

function updateSoundButton() {
  const button = $('#btn-sound');
  button.setAttribute('aria-pressed', String(state.soundEnabled));
  button.setAttribute('aria-label', state.soundEnabled ? 'Silenciar sonidos' : 'Activar sonidos');
  $('#sound-icon').textContent = state.soundEnabled ? '♪' : '♪̸';
}

function playTone(frequency, duration = 0.12, type = 'sine', volume = 0.08) {
  if (!state.soundEnabled) return;
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) {
    state.soundEnabled = false;
    updateSoundButton();
    saveLocalState();
    showToast('El sonido no está disponible en este navegador.');
    return;
  }
  try {
    if (!audioContext) audioContext = new AudioContextConstructor();
    if (audioContext.state === 'suspended') audioContext.resume();
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, audioContext.currentTime);
    gain.gain.setValueAtTime(volume, audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + duration);
    oscillator.connect(gain);
    gain.connect(audioContext.destination);
    oscillator.start();
    oscillator.stop(audioContext.currentTime + duration);
  } catch (error) {
    console.warn('No se pudo reproducir el sonido.', error);
    state.soundEnabled = false;
    updateSoundButton();
    saveLocalState();
    showToast('El sonido se desactivó porque no está disponible.');
  }
}

function openModal(title, message, confirmText, onConfirm, options = {}) {
  const dialog = $('#confirm-dialog');
  $('#modal-title').textContent = title;
  $('#modal-message').textContent = message;
  $('#modal-confirm').textContent = confirmText;
  $('#modal-confirm').classList.toggle('is-danger', Boolean(options.danger));
  dialog.returnValue = '';
  modalConfirmCallback = onConfirm;
  modalCancelCallback = options.onCancel || null;
  dialog.showModal();
  $('#modal-cancel').focus();
}

$('#confirm-dialog').addEventListener('close', (event) => {
  const callback = event.currentTarget.returnValue === 'confirm' ? modalConfirmCallback : modalCancelCallback;
  modalConfirmCallback = null;
  modalCancelCallback = null;
  if (callback) callback();
});

$('#confirm-dialog').addEventListener('cancel', (event) => {
  event.preventDefault();
  event.currentTarget.close('cancel');
});

function saveScreenState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      name: state.name,
      categories: state.categories,
      enabledLetters: state.enabledLetters,
      timerSeconds: state.timerSeconds,
      soundEnabled: state.soundEnabled,
      roomId: state.roomId,
      roomCode: state.roomCode,
      offlineGame: getOfflineGame(),
      currentScreen: state.currentScreen
    }));
  } catch (error) {
    console.error('No se pudo guardar la sala localmente.', error);
    showToast('No se pudo guardar la sala en este dispositivo.');
  }
}

function getOfflineGame() {
  return state.room?.offline
    ? { room: state.room, players: state.players, answers: state.answers }
    : null;
}

function showScreen(screenId, options = {}) {
  ['setup', 'lobby', 'play', 'score', 'summary'].forEach((id) => {
    $(`#screen-${id}`).hidden = id !== screenId;
  });
  const heading = $(SCREEN_HEADINGS[screenId]);
  $('#skip-link').href = `#${heading.id}`;
  $('#app-intro').hidden = screenId !== 'setup';
  document.body.classList.toggle('is-game', screenId === 'play' || screenId === 'score');
  if (screenId === 'play' || screenId === 'score') {
    $('#orientation-notice').dataset.dismissed = 'false';
  }
  state.currentScreen = screenId;
  saveScreenState();
  if (options.scroll !== false) window.scrollTo({ top: 0, behavior: 'smooth' });
  if (options.focus !== false) {
    const target = options.focusSelector ? $(options.focusSelector) : heading;
    if (target) {
      if (!target.hasAttribute('tabindex') && target.tagName !== 'BUTTON' && target.tagName !== 'INPUT') {
        target.setAttribute('tabindex', '-1');
      }
      window.requestAnimationFrame(() => target.focus({ preventScroll: true }));
    }
  }
}

function renderCategories() {
  const activeCount = state.categories.filter((category) => category.active).length;
  $('#active-cats-count').textContent = `${activeCount} de ${state.categories.length} activas`;
  $('#categories-list').innerHTML = state.categories.map((category) => `
    <li class="category-chip">
      <button class="category-toggle" type="button" data-category-toggle="${escapeHtml(category.id)}" aria-pressed="${category.active}">
        <span class="category-state-icon" aria-hidden="true">${category.active ? '✓' : '○'}</span>
        <span>${escapeHtml(category.name)}</span>
      </button>
      <button class="category-remove" type="button" data-category-remove="${escapeHtml(category.id)}" aria-label="Eliminar categoría ${escapeHtml(category.name)}">×</button>
    </li>
  `).join('');
}

function renderLetters() {
  $('#available-letters-count').textContent = state.enabledLetters.length;
  $('#letters-grid').innerHTML = LETTERS.map((letter) => {
    const enabled = state.enabledLetters.includes(letter);
    return `<button class="letter-button" type="button" data-letter="${letter}"
      aria-label="Letra ${letter}, ${enabled ? 'seleccionada' : 'no seleccionada'}"
      aria-pressed="${enabled}">${letter}</button>`;
  }).join('');
}

function renderTimerButtons() {
  $('#timer-badge').textContent = state.timerSeconds ? `${state.timerSeconds} segundos` : 'Sin límite';
  $$('.timer-button').forEach((button) => {
    button.setAttribute('aria-pressed', String(Number(button.dataset.seconds) === state.timerSeconds));
  });
}

function renderSetup() {
  $('#player-name-input').value = state.name;
  renderCategories();
  renderLetters();
  renderTimerButtons();
}

function setBackendReady(ready, message = '') {
  $('#backend-status').hidden = ready;
  $('#backend-status').textContent = message;
  $$('#create-room-form button, #join-room-form button').forEach((button) => { button.disabled = !ready; });
  setConnectionStatus(ready ? 'Conectado' : 'Sin conexión', ready ? 'connected' : 'error');
}

function requirePlayerName() {
  const input = $('#player-name-input');
  const name = input.value.trim();
  if (!name) {
    input.setCustomValidity('Escribe tu nombre antes de continuar.');
    input.reportValidity();
    input.focus();
    return '';
  }
  input.setCustomValidity('');
  state.name = name.slice(0, 24);
  scheduleLocalSave();
  return state.name;
}

function requireSupabase() {
  if (!window.StopRoomService || !window.StopRoomService.userId) {
    throw new Error('La conexión con la sala no está lista. Comprueba la configuración e inténtalo de nuevo.');
  }
}

function isHost() {
  return Boolean(state.room && state.room.host_id === currentPlayerId());
}

function currentPlayerId() {
  return state.room?.offline ? 'solo-player' : window.StopRoomService?.userId;
}

function startSoloGame() {
  setMessage('#setup-message', '');
  const name = requirePlayerName();
  if (!name) return;
  const categories = state.categories.filter((category) => category.active).map((category) => category.name);
  if (!categories.length) {
    setMessage('#setup-message', 'Activa al menos una categoría.');
    return;
  }
  if (!state.enabledLetters.length) {
    setMessage('#setup-message', 'Selecciona al menos una letra.');
    return;
  }

  window.StopRoomService?.unsubscribe();
  state.roomId = `solo-${Date.now()}`;
  state.roomCode = 'SOLO';
  state.room = {
    id: state.roomId,
    code: state.roomCode,
    offline: true,
    host_id: 'solo-player',
    status: 'lobby',
    round_number: 0,
    letter: null,
    categories,
    letters: [...state.enabledLetters],
    used_letters: [],
    played_letters: [],
    timer_seconds: state.timerSeconds,
    round_started_at: null,
    scores_ready: false
  };
  state.players = [{ room_id: state.roomId, user_id: 'solo-player', name }];
  state.answers = [];
  answerDrafts.clear();
  answerDraftRoomId = null;
  answerDraftRound = null;
  setConnectionStatus('Modo individual', 'connected');
  persistOfflineGame();
  routeRoom(null);
}

function persistOfflineGame() {
  if (!state.room?.offline) return;
  try {
    localStorage.setItem(OFFLINE_GAME_KEY, JSON.stringify({
      room: state.room,
      players: state.players,
      answers: state.answers
    }));
    saveScreenState();
  } catch (error) {
    console.error('No se pudo guardar la partida individual.', error);
    showToast('No se pudo guardar la partida individual en este dispositivo.');
  }
}

async function createRoom(event) {
  event.preventDefault();
  setMessage('#setup-message', '');
  try {
    requireSupabase();
    const name = requirePlayerName();
    if (!name) return;
    const categories = state.categories.filter((category) => category.active).map((category) => category.name);
    if (!categories.length) throw new Error('Activa al menos una categoría.');
    if (!state.enabledLetters.length) throw new Error('Selecciona al menos una letra.');
    const room = await window.StopRoomService.createRoom({
      name,
      categories,
      letters: state.enabledLetters,
      timerSeconds: state.timerSeconds
    });
    await enterRoom(room);
    playTone(640, 0.1);
  } catch (error) {
    console.error('No se pudo crear la sala.', error);
    setMessage('#setup-message', error.message || 'No se pudo crear la sala.');
  }
}

async function joinRoom(event) {
  event.preventDefault();
  setMessage('#setup-message', '');
  try {
    requireSupabase();
    const name = requirePlayerName();
    if (!name) return;
    const codeInput = $('#room-code-input');
    const code = codeInput.value.trim().toUpperCase();
    if (!/^[A-F0-9]{6}$/.test(code)) {
      codeInput.setCustomValidity('El código debe tener seis caracteres.');
      codeInput.reportValidity();
      codeInput.focus();
      return;
    }
    codeInput.setCustomValidity('');
    const room = await window.StopRoomService.joinRoom({ code, name });
    await enterRoom(room);
  } catch (error) {
    console.error('No se pudo entrar a la sala.', error);
    setMessage('#setup-message', error.message || 'No se pudo entrar a la sala.');
  }
}

async function enterRoom(room) {
  state.roomId = room.id;
  state.roomCode = room.code;
  state.room = room;
  state.categories = (room.categories || []).map((name, index) => ({ id: `room-${index}`, name, active: true }));
  saveScreenState();
  const snapshot = await window.StopRoomService.fetchSnapshot(room.id);
  applySnapshot(snapshot);
  window.StopRoomService.subscribe(room.id, queueRoomRefresh, (error) => {
    console.error('Problema con la conexión en tiempo real.', error);
    setConnectionStatus('Reconectando…', 'error');
    showToast(error.message);
  });
  setConnectionStatus('Conectando a la sala…');
  if (state.room.status === 'scoring' && isHost() && !state.room.scores_ready) {
    await applySuggestedScores();
    applySnapshot(await window.StopRoomService.fetchSnapshot(room.id));
  }
  await routeRoom(null);
}

function applySnapshot(snapshot) {
  state.room = snapshot.room;
  state.players = snapshot.players;
  state.answers = snapshot.answers;
  state.onlineIds = window.StopRoomService.getOnlineIds();
  state.roomId = snapshot.room.id;
  state.roomCode = snapshot.room.code;
  setConnectionStatus('En vivo', 'connected');
  saveScreenState();
}

function queueRoomRefresh() {
  state.onlineIds = window.StopRoomService.getOnlineIds();
  if (state.currentScreen === 'lobby') renderLobby();
  if (state.currentScreen === 'play') renderPlayerProgress();
  window.clearTimeout(roomRefreshTimer);
  roomRefreshTimer = window.setTimeout(refreshRoomData, 120);
}

async function refreshRoomData() {
  if (!state.roomId) return;
  if (roomRefreshInProgress) {
    roomRefreshQueued = true;
    return;
  }
  roomRefreshInProgress = true;
  try {
    do {
      roomRefreshQueued = false;
      const previousStatus = state.room?.status || null;
      let snapshot = await window.StopRoomService.fetchSnapshot(state.roomId);
      if (previousStatus === 'playing' && snapshot.room.status === 'scoring') {
        await flushOwnAnswers();
        snapshot = await window.StopRoomService.fetchSnapshot(state.roomId);
      }
      applySnapshot(snapshot);
      if (snapshot.room.status === 'scoring' && isHost() && !snapshot.room.scores_ready && !applyingSuggestions) {
        await applySuggestedScores();
        snapshot = await window.StopRoomService.fetchSnapshot(state.roomId);
        applySnapshot(snapshot);
      }
      await routeRoom(previousStatus);
    } while (roomRefreshQueued);
  } catch (error) {
    console.error('No se pudo actualizar la sala.', error);
    setConnectionStatus('Sincronizando…', 'error');
    showToast('No se pudo actualizar la partida. Revisa tu conexión.');
  } finally {
    roomRefreshInProgress = false;
  }
}

function routeRoom(previousStatus) {
  if (!state.room) return;
  switch (state.room.status) {
    case 'lobby':
      renderLobby();
      if (state.currentScreen !== 'lobby') showScreen('lobby');
      break;
    case 'playing':
      if (previousStatus !== 'playing' || state.currentScreen !== 'play') {
        renderPlayScreen();
        showScreen('play', { focusSelector: '#play-inputs-list input' });
        startTimer();
      } else {
        renderPlayerProgress();
      }
      break;
    case 'scoring':
      stopTimer();
      renderScoreScreen(true);
      if (state.currentScreen !== 'score') showScreen('score');
      break;
    case 'finished':
      stopTimer();
      renderSummary();
      if (state.currentScreen !== 'summary') showScreen('summary');
      break;
  }
}

function renderLobby() {
  if (!state.room) return;
  $('#lobby-room-code').textContent = state.room.code;
  $('#lobby-code-label').textContent = state.room.offline ? 'PARTIDA INDIVIDUAL' : 'COMPARTE ESTE CÓDIGO';
  $('#lobby-copy-code').hidden = Boolean(state.room.offline);
  $('#lobby-player-count').textContent = state.players.length;
  $('#lobby-categories').innerHTML = `<strong>Categorías:</strong> ${state.room.categories.map(escapeHtml).join(', ')}`;
  $('#lobby-timer').innerHTML = `<strong>Tiempo:</strong> ${state.room.timer_seconds ? `${state.room.timer_seconds} segundos por ronda` : 'sin límite'}`;
  $('#lobby-player-list').innerHTML = state.players.map((player) => {
    const online = state.onlineIds.includes(player.user_id);
    const host = player.user_id === state.room.host_id;
    return `<li class="player-row">
      <span class="player-name">${escapeHtml(player.name)}${player.user_id === currentPlayerId() ? ' (tú)' : ''}</span>
      <span class="player-badge">${state.room.offline ? 'Individual' : host ? 'Anfitrión' : online ? 'Conectado' : 'Desconectado'}</span>
    </li>`;
  }).join('');
  $('#lobby-start-button').hidden = !isHost();
  $('.live-indicator').hidden = Boolean(state.room.offline);
  $('#lobby-waiting').textContent = isHost()
    ? state.room.offline ? 'Juega a tu ritmo. Tus respuestas y puntajes se guardan en este dispositivo.' : 'Comparte el código. Cuando estén listos, inicia la primera ronda.'
    : 'Esperando a que el anfitrión inicie la partida.';
}

function allRoundAnswers() {
  if (!state.room) return [];
  return state.answers.filter((answer) => Number(answer.round_number) === Number(state.room.round_number));
}

function answerFor(playerId, category, answers = allRoundAnswers()) {
  return answers.find((answer) => answer.player_id === playerId && answer.category === category) || {
    room_id: state.roomId,
    round_number: state.room?.round_number || 0,
    player_id: playerId,
    category,
    answer: '',
    points: 0
  };
}

function renderPlayScreen() {
  if (!state.room) return;
  if (answerDraftRoomId !== state.room.id || answerDraftRound !== state.room.round_number) {
    answerDraftRoomId = state.room.id;
    answerDraftRound = state.room.round_number;
    answerDrafts.clear();
    state.room.categories.forEach((category) => {
      answerDrafts.set(category, answerFor(currentPlayerId(), category).answer || '');
    });
  }
  $('#active-letter-box').textContent = state.room.letter;
  $('#active-letter-box').setAttribute('aria-label', `Letra ${state.room.letter}`);
  $('#play-letter-inline').textContent = state.room.letter;
  $('#play-round-num').textContent = state.room.round_number;
  $('#play-room-code').textContent = state.room.offline ? 'Partida individual · guardado local' : `Sala ${state.room.code}`;
  $('#play-instructions').textContent = state.room.offline
    ? 'Tus respuestas se guardan en este dispositivo al detener la ronda.'
    : 'Las respuestas se comparten en vivo al detener la ronda.';
  const answers = allRoundAnswers();
  $('#play-inputs-list').innerHTML = state.room.categories.map((category, index) => {
    const row = answerFor(currentPlayerId(), category, answers);
    const answer = answerDrafts.get(category) ?? row.answer;
    return `<div class="answer-card" id="answer-card-${index}">
      <label for="answer-input-${index}">${escapeHtml(category)}</label>
      <input id="answer-input-${index}" class="answer-input" type="text" maxlength="60" autocomplete="off"
        aria-describedby="answer-feedback-${index}" aria-invalid="false"
        data-answer-index="${index}" value="${escapeHtml(answer)}" placeholder="Empieza con ${escapeHtml(state.room.letter)}...">
      <span id="answer-feedback-${index}" class="answer-validity">Empieza con ${escapeHtml(state.room.letter)}</span>
    </div>`;
  }).join('');
  state.room.categories.forEach((category, index) => {
    const row = answerFor(currentPlayerId(), category, answers);
    updateAnswerFeedback(index, answerDrafts.get(category) ?? row.answer);
  });
  renderPlayerProgress();
}

function updateAnswerFeedback(index, value) {
  const answer = String(value || '').trim();
  const letter = state.room.letter;
  const card = $(`#answer-card-${index}`);
  const input = $(`#answer-input-${index}`);
  const feedback = $(`#answer-feedback-${index}`);
  if (!card || !input || !feedback) return;
  card.classList.remove('is-valid', 'is-invalid');
  feedback.classList.remove('is-valid', 'is-invalid');
  if (!answer) {
    input.setAttribute('aria-invalid', 'false');
    feedback.textContent = `Empieza con ${letter}`;
    return;
  }
  const valid = normalizeInitial(answer) === normalizeInitial(letter);
  card.classList.add(valid ? 'is-valid' : 'is-invalid');
  feedback.classList.add(valid ? 'is-valid' : 'is-invalid');
  feedback.textContent = valid ? 'Respuesta válida' : `Debe empezar con ${letter}`;
  input.setAttribute('aria-invalid', String(!valid));
}

function handleAnswerInput(input) {
  if (!state.room || state.room.status !== 'playing') return;
  const index = Number(input.dataset.answerIndex);
  const category = state.room.categories[index];
  if (!category) return;
  updateAnswerFeedback(index, input.value);
  answerDrafts.set(category, input.value);
  renderPlayerProgress();
  scheduleAnswerSave();
}

function ownAnswerRows() {
  const playerId = currentPlayerId();
  if (!state.room || !playerId) return [];
  return state.room.categories.map((category) => {
    const row = answerFor(playerId, category);
    return {
      room_id: state.room.id,
      round_number: state.room.round_number,
      player_id: playerId,
      category,
      answer: answerDrafts.get(category) ?? row.answer ?? '',
      points: Number(row.points) || 0
    };
  });
}

function scheduleAnswerSave() {
  window.clearTimeout(answerSaveTimer);
  answerSaveTimer = window.setTimeout(() => {
    pendingAnswerSave = pendingAnswerSave.then(saveOwnAnswers).catch((error) => {
      console.error('No se pudieron guardar las respuestas.', error);
      showToast('No se pudieron sincronizar las respuestas.');
    });
  }, 300);
}

async function flushOwnAnswers() {
  window.clearTimeout(answerSaveTimer);
  answerSaveTimer = null;
  pendingAnswerSave = pendingAnswerSave.then(saveOwnAnswers);
  await pendingAnswerSave;
}

async function saveOwnAnswers() {
  if (!state.room || !currentPlayerId() || !state.room.round_number) return;
  if (state.room.offline) {
    ownAnswerRows().forEach(mergeAnswer);
    persistOfflineGame();
    return;
  }
  const savedRows = await window.StopRoomService.saveAnswers(ownAnswerRows());
  savedRows.forEach((saved) => mergeAnswer(saved));
}

function mergeAnswer(updated) {
  const index = state.answers.findIndex((answer) => answer.room_id === updated.room_id
    && Number(answer.round_number) === Number(updated.round_number)
    && answer.player_id === updated.player_id
    && answer.category === updated.category);
  if (index === -1) state.answers.push(updated);
  else state.answers[index] = { ...state.answers[index], ...updated };
}

function renderPlayerProgress() {
  if (!state.room) return;
  const currentAnswers = allRoundAnswers();
  const activeCount = state.players.length;
  $('#play-player-count').textContent = state.room.offline
    ? 'Partida individual'
    : `${activeCount} ${activeCount === 1 ? 'jugador' : 'jugadores'} en la sala`;
  $('#play-player-list').innerHTML = state.players.map((player) => {
    const answeredCount = player.user_id === currentPlayerId()
      ? state.room.categories.filter((category) => (answerDrafts.get(category) || '').trim()).length
      : currentAnswers.filter((answer) => answer.player_id === player.user_id && answer.answer.trim()).length;
    const online = state.room.offline || state.onlineIds.includes(player.user_id);
    const host = player.user_id === state.room.host_id;
    return `<li class="player-row">
      <span class="player-name">${escapeHtml(player.name)}${player.user_id === currentPlayerId() ? ' (tú)' : ''}</span>
      <span class="player-progress">${answeredCount} de ${state.room.categories.length} respuestas</span>
      <span class="player-badge">${state.room.offline ? 'Individual' : host ? 'Anfitrión' : online ? 'En línea' : 'Desconectado'}</span>
    </li>`;
  }).join('');
}

function timerRemaining() {
  return timerDeadline ? Math.max(0, Math.ceil((timerDeadline - Date.now()) / 1000)) : 0;
}

function startTimer() {
  stopTimer();
  const roundStarted = Date.parse(state.room?.round_started_at || '');
  const seconds = Number(state.room?.timer_seconds) || 0;
  const display = $('#play-timer-display');
  $('#timer-announcer').textContent = '';
  if (!seconds || !Number.isFinite(roundStarted)) {
    display.textContent = '∞';
    display.classList.remove('is-urgent');
    return;
  }
  timerDeadline = roundStarted + seconds * 1000;
  updateTimerDisplay();
  timerInterval = window.setInterval(updateTimerDisplay, 250);
}

function updateTimerDisplay() {
  const remaining = timerRemaining();
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  $('#play-timer-display').textContent = minutes
    ? `${minutes}:${String(seconds).padStart(2, '0')}`
    : `${seconds} s`;
  $('#play-timer-display').classList.toggle('is-urgent', remaining > 0 && remaining <= 10);
  if (remaining === 10) $('#timer-announcer').textContent = 'Quedan diez segundos.';
  if (remaining <= 0 && state.room?.status === 'playing') {
    $('#timer-announcer').textContent = 'Se acabó el tiempo.';
    triggerStop(true);
  }
}

function stopTimer() {
  window.clearInterval(timerInterval);
  timerInterval = null;
  timerDeadline = null;
}

function chooseNextLetter() {
  const available = state.room.letters.filter((letter) => !state.room.used_letters.includes(letter));
  if (available.length) return available[Math.floor(Math.random() * available.length)];
  return null;
}

async function startRound() {
  if (!isHost()) return;
  const letter = chooseNextLetter();
  if (!letter) {
    openModal(
      'No quedan letras',
      'Ya se usaron todas las letras seleccionadas. ¿Quieres volver a habilitarlas?',
      'Reiniciar letras',
      async () => {
        try {
          if (state.room.offline) {
            state.room.used_letters = [];
            persistOfflineGame();
          } else {
            await window.StopRoomService.updateRoom(state.roomId, { used_letters: [] });
            await refreshRoomData();
          }
          const nextLetter = chooseNextLetter();
          if (nextLetter) await startRoundWithLetter(nextLetter);
        } catch (error) {
          handleRoomError('No se pudo reiniciar la lista de letras.', error);
        }
      },
      { onCancel: () => state.room.status === 'scoring' ? null : null }
    );
    return;
  }
  await startRoundWithLetter(letter);
}

async function startRoundWithLetter(letter) {
  try {
    await pendingScoreWrites;
    if (state.room.offline) {
      const previousStatus = state.room.status;
      state.room.status = 'playing';
      state.room.round_number += 1;
      state.room.letter = letter;
      state.room.used_letters.push(letter);
      state.room.played_letters.push(letter);
      state.room.round_started_at = new Date().toISOString();
      state.room.scores_ready = false;
      answerDraftRoomId = null;
      answerDraftRound = null;
      answerDrafts.clear();
      state.answers.push(...state.players.flatMap((player) => state.room.categories.map((category) => ({
        room_id: state.room.id,
        round_number: state.room.round_number,
        player_id: player.user_id,
        category,
        answer: '',
        points: 0
      }))));
      persistOfflineGame();
      routeRoom(previousStatus);
      playTone(720, 0.12, 'triangle');
      return;
    }
    requireSupabase();
    await window.StopRoomService.startRound(state.roomId, letter);
    await refreshRoomData();
    playTone(720, 0.12, 'triangle');
  } catch (error) {
    handleRoomError('No se pudo iniciar la ronda.', error);
  }
}

async function triggerStop(fromTimer = false) {
  if (!state.room || state.room.status !== 'playing') return;
  stopTimer();
  try {
    await flushOwnAnswers();
    if (state.room.offline) {
      state.room.status = 'scoring';
      state.room.scores_ready = false;
      await applySuggestedScores();
      persistOfflineGame();
      routeRoom('playing');
      playTone(520, 0.12, 'triangle', 0.14);
      showToast(fromTimer ? 'Se acabó el tiempo. Revisa tus respuestas.' : '¡STOP! Revisa tus respuestas.');
      return;
    }
    const stopped = await window.StopRoomService.stopRound(state.roomId);
    if (!stopped) return;
    playTone(520, 0.12, 'triangle', 0.14);
    if ('vibrate' in navigator) navigator.vibrate([100, 50, 150]);
    showToast(fromTimer ? 'Se acabó el tiempo. Todos a comparar.' : '¡STOP! Revisen las respuestas.');
    await refreshRoomData();
  } catch (error) {
    handleRoomError('No se pudo detener la ronda.', error);
  }
}

function validForLetter(answer) {
  return Boolean(answer.trim()) && normalizeInitial(answer) === normalizeInitial(state.room.letter);
}

function duplicateKey(answer) {
  return normalizeText(answer).replace(/\s+/g, ' ');
}

async function applySuggestedScores() {
  if (applyingSuggestions || !isHost() || state.room.status !== 'scoring') return;
  applyingSuggestions = true;
  try {
    const answers = allRoundAnswers();
    const countsByCategory = new Map();
    state.room.categories.forEach((category) => {
      const counts = new Map();
      answers.filter((row) => row.category === category && validForLetter(row.answer))
        .forEach((row) => {
          const key = duplicateKey(row.answer);
          counts.set(key, (counts.get(key) || 0) + 1);
        });
      countsByCategory.set(category, counts);
    });
    const updates = answers.map((row) => {
      let points = 0;
      if (validForLetter(row.answer)) {
        const count = countsByCategory.get(row.category).get(duplicateKey(row.answer));
        points = count > 1 ? 50 : 100;
      }
      return { ...row, points };
    });
    if (state.room.offline) {
      updates.forEach(mergeAnswer);
      state.room.scores_ready = true;
      persistOfflineGame();
      return;
    }
    const saved = await window.StopRoomService.updateScores(updates);
    saved.forEach(mergeAnswer);
    await window.StopRoomService.updateRoom(state.roomId, { scores_ready: true });
  } catch (error) {
    handleRoomError('No se pudieron calcular los puntajes sugeridos.', error);
  } finally {
    applyingSuggestions = false;
  }
}

function scoreFocusDescriptor() {
  const active = document.activeElement;
  if (active?.matches('[data-score-preset]')) {
    return { type: 'preset', player: active.dataset.player, category: active.dataset.categoryIndex, points: active.dataset.points };
  }
  if (active?.matches('[data-score-input]')) {
    return { type: 'input', player: active.dataset.player, category: active.dataset.categoryIndex };
  }
  return null;
}

function renderScoreScreen(preserveFocus = false) {
  if (!state.room) return;
  const focus = preserveFocus ? scoreFocusDescriptor() : null;
  const answers = allRoundAnswers();
  $('#score-round-num').textContent = state.room.round_number;
  $('#score-letter').textContent = state.room.letter;

  $('#score-board').innerHTML = state.players.map((player) => {
    const playerRows = state.room.categories.map((category, categoryIndex) => {
      const row = answerFor(player.user_id, category, answers);
      const word = row.answer.trim();
      const canScore = isHost() && state.room.scores_ready;
      return `<div class="scored-answer">
        <p class="scored-answer-category">${escapeHtml(category)}</p>
        <p class="scored-answer-word ${word ? '' : 'is-empty'}">${word ? escapeHtml(word) : 'Sin respuesta'}</p>
        ${canScore ? `<div class="score-controls" role="group" aria-label="Puntaje para ${escapeHtml(player.name)}, ${escapeHtml(category)}">
          ${SCORE_PRESETS.map((points) => `<button class="score-preset" type="button"
            data-score-preset data-player="${escapeHtml(player.user_id)}" data-category-index="${categoryIndex}" data-points="${points}"
            aria-label="Asignar ${points} puntos a ${escapeHtml(player.name)} por ${escapeHtml(category)}"
            aria-pressed="${Number(row.points) === points}">${points}</button>`).join('')}
        </div>
        <label class="score-manual-label" for="score-input-${escapeHtml(player.user_id)}-${categoryIndex}">Puntaje personalizado</label>
        <input id="score-input-${escapeHtml(player.user_id)}-${categoryIndex}" class="score-manual" type="number" min="0" max="9999" step="1"
          data-score-input data-player="${escapeHtml(player.user_id)}" data-category-index="${categoryIndex}"
          value="${Number(row.points) || 0}" aria-label="Puntaje para ${escapeHtml(player.name)}, ${escapeHtml(category)}">`
          : `<p class="readonly-score">${Number(row.points) || 0} puntos</p>`}
      </div>`;
    }).join('');
    const total = playerRowsTotal(player.user_id, answers);
    return `<article class="player-score-card">
      <div class="player-score-heading"><h3>${escapeHtml(player.name)}${player.user_id === state.room.host_id ? ' · anfitrión' : ''}</h3><span class="player-total">${total} pts</span></div>
      <div class="player-answer-grid">${playerRows}</div>
    </article>`;
  }).join('');

  $('#your-round-score').textContent = playerRowsTotal(currentPlayerId(), answers);
  $('#host-score-actions').hidden = !isHost() || !state.room.scores_ready;
  $('#score-waiting').textContent = isHost()
    ? state.room.offline
      ? 'Puntajes sugeridos listos. Puedes ajustarlos, jugar otra ronda o finalizar.'
      : state.room.scores_ready ? 'Ajusta los puntos si hace falta y continúa cuando estén listos.' : 'Calculando puntajes sugeridos…'
    : 'Compara las respuestas con tus amigos. El anfitrión ajusta los puntajes y continúa la partida.';
  if (focus) {
    let target;
    if (focus.type === 'preset') {
      target = $(`[data-score-preset][data-player="${CSS.escape(focus.player)}"][data-category-index="${focus.category}"][data-points="${focus.points}"]`);
    } else {
      target = $(`[data-score-input][data-player="${CSS.escape(focus.player)}"][data-category-index="${focus.category}"]`);
    }
    target?.focus({ preventScroll: true });
  }
}

function playerRowsTotal(playerId, answers = allRoundAnswers()) {
  return answers.filter((row) => row.player_id === playerId)
    .reduce((total, row) => total + (Number(row.points) || 0), 0);
}

function playerTotalScore(playerId) {
  return state.answers.filter((row) => row.player_id === playerId)
    .reduce((total, row) => total + (Number(row.points) || 0), 0);
}

function renderSummary() {
  if (!state.room) return;
  $('#final-room-code').textContent = state.room.offline ? 'Individual' : state.room.code;
  $('#summary-copy-code').hidden = Boolean(state.room.offline);
  $('#ranking-description').textContent = state.room.offline
    ? 'Tu puntuación acumulada en esta partida.'
    : 'Puntajes acumulados de todos los jugadores.';
  const rounds = [...new Set(state.answers.map((answer) => Number(answer.round_number)))].filter(Number.isFinite).sort((a, b) => a - b);
  $('#final-rounds-count').textContent = `${rounds.length} ${rounds.length === 1 ? 'ronda jugada' : 'rondas jugadas'}`;
  const ranking = [...state.players].sort((a, b) => playerTotalScore(b.user_id) - playerTotalScore(a.user_id));
  $('#final-ranking').innerHTML = ranking.map((player, index) => `
    <li class="player-row">
      <span class="rank-position" aria-label="Puesto ${index + 1}">${index + 1}.</span>
      <span class="player-name">${escapeHtml(player.name)}${player.user_id === currentPlayerId() ? ' (tú)' : ''}</span>
      <span class="player-total">${playerTotalScore(player.user_id)} puntos</span>
    </li>
  `).join('');
  $('#room-history').innerHTML = rounds.map((roundNumber) => {
    const roundAnswers = state.answers.filter((answer) => Number(answer.round_number) === roundNumber);
    const total = roundAnswers.reduce((sum, answer) => sum + (Number(answer.points) || 0), 0);
    const letter = state.room.played_letters?.[roundNumber - 1] || '•';
    return `<details class="history-round">
      <summary><span class="history-round-label">Ronda ${roundNumber} · Letra ${escapeHtml(letter)}</span><span class="history-total">${total} puntos en total</span></summary>
      <div class="history-answers">${roundAnswers.map((answer) => {
        const player = state.players.find((item) => item.user_id === answer.player_id);
        return `<div class="history-answer"><span>${escapeHtml(player?.name || 'Jugador')} · ${escapeHtml(answer.category)}: <strong>${answer.answer ? escapeHtml(answer.answer) : 'Sin respuesta'}</strong></span><span>${Number(answer.points) || 0} pts</span></div>`;
      }).join('')}</div>
    </details>`;
  }).join('');
}

function handleRoomError(message, error) {
  console.error(message, error);
  showToast(`${message} ${error?.message || ''}`.trim());
}

async function copyRoomCode() {
  if (!state.roomCode) return;
  try {
    await navigator.clipboard.writeText(state.roomCode);
    showToast(`Código ${state.roomCode} copiado.`);
  } catch (error) {
    console.warn('No se pudo copiar el código automáticamente.', error);
    showToast(`Comparte este código: ${state.roomCode}`);
  }
}

async function leaveRoom() {
  if (!state.room) {
    clearRoomState();
    showScreen('setup');
    return;
  }
  openModal(
    state.room.offline ? '¿Terminar la partida individual?' : '¿Salir de la sala?',
    isHost()
      ? state.room.offline
        ? 'El marcador final quedará guardado en este dispositivo.'
        : 'La partida se cerrará para todos los jugadores. El historial quedará guardado en la sala.'
      : 'Dejarás de ver la partida en este dispositivo. El anfitrión y el historial no se borrarán.',
    isHost() ? state.room.offline ? 'Finalizar' : 'Cerrar sala' : 'Salir',
    async () => {
      try {
        stopTimer();
        if (state.room.offline) {
          if (state.room.status !== 'finished') {
            await finishGame();
          } else {
            clearRoomState();
            renderSetup();
            showScreen('setup');
          }
          return;
        }
        if (isHost() && state.room.status !== 'finished') {
          await window.StopRoomService.updateRoom(state.roomId, { status: 'finished' });
        }
        window.StopRoomService.unsubscribe();
        clearRoomState();
        renderSetup();
        showScreen('setup');
      } catch (error) {
        handleRoomError('No se pudo salir de la sala.', error);
      }
    },
    { danger: isHost() }
  );
}

function clearRoomState() {
  if (state.room?.offline) {
    try {
      localStorage.removeItem(OFFLINE_GAME_KEY);
    } catch (error) {
      console.error('No se pudo borrar la partida individual guardada.', error);
      showToast('No se pudo borrar la partida guardada de este dispositivo.');
    }
  }
  window.StopRoomService?.unsubscribe();
  state.room = null;
  state.roomId = null;
  state.roomCode = '';
  state.players = [];
  state.answers = [];
  state.onlineIds = [];
  answerDraftRoomId = null;
  answerDraftRound = null;
  answerDrafts.clear();
  state.currentScreen = 'setup';
  saveScreenState();
}

function updateAnswerScore(playerId, category, points, rerender = true) {
  if (!isHost() || state.room.status !== 'scoring' || !state.room.scores_ready) return;
  const row = answerFor(playerId, category);
  const score = Math.max(0, Math.min(9999, Math.trunc(Number(points) || 0)));
  row.points = score;
  mergeAnswer(row);
  if (rerender) {
    renderScoreScreen(true);
  } else {
    const input = $(`[data-score-input][data-player="${CSS.escape(playerId)}"][data-category-index="${state.room.categories.indexOf(category)}"]`);
    const card = input?.closest('.player-score-card');
    if (input) input.value = score;
    card?.querySelector('.player-total')?.replaceChildren(`${playerRowsTotal(playerId)} pts`);
    if (playerId === currentPlayerId()) {
      $('#your-round-score').textContent = playerRowsTotal(playerId);
    }
    input?.closest('.scored-answer')?.querySelectorAll('[data-score-preset]').forEach((button) => {
      button.setAttribute('aria-pressed', String(Number(button.dataset.points) === score));
    });
  }
  if (state.room.offline) {
    persistOfflineGame();
    return;
  }
  pendingScoreWrites = pendingScoreWrites.then(() => window.StopRoomService.updateScores([{
    room_id: state.room.id,
    round_number: state.room.round_number,
    player_id: playerId,
    category,
    answer: row.answer || '',
    points: score
  }])).then((saved) => saved.forEach(mergeAnswer)).catch((error) => {
    console.error('No se pudo guardar el puntaje.', error);
    showToast('No se pudo sincronizar este puntaje.');
  });
}

async function finishGame() {
  if (!isHost()) return;
  try {
    await pendingScoreWrites;
    if (state.room.offline) {
      state.room.status = 'finished';
      persistOfflineGame();
      routeRoom('scoring');
      return;
    }
    await window.StopRoomService.updateRoom(state.roomId, { status: 'finished' });
    await refreshRoomData();
  } catch (error) {
    handleRoomError('No se pudo finalizar la partida.', error);
  }
}

async function copyAndShareCode() {
  await copyRoomCode();
}

function renderInitialSetup() {
  renderSetup();
  showScreen('setup', { focus: false, scroll: false });
}

async function initialize() {
  loadLocalState();
  loadOfflineGame();
  renderInitialSetup();
  updateSoundButton();
  registerOfflineSupport();

  if (state.room?.offline) {
    setConnectionStatus('Modo individual', 'connected');
    routeRoom(null);
    return;
  }

  try {
    setConnectionStatus('Conectando…');
    await window.StopRoomService.connect();
    setBackendReady(true);
    if (state.roomCode && state.name) {
      try {
        const room = await window.StopRoomService.joinRoom({ code: state.roomCode, name: state.name });
        await enterRoom(room);
      } catch (error) {
        console.error('No se pudo retomar la sala guardada.', error);
        clearRoomState();
        setMessage('#setup-message', `No se pudo retomar la sala guardada: ${error.message}`);
        showScreen('setup', { focus: false });
      }
    }
  } catch (error) {
    console.error('No se pudo preparar la conexión multijugador.', error);
    const config = window.STOP_CONFIG || {};
    const message = config.supabaseUrl && config.supabaseAnonKey
      ? `No se pudo conectar a Supabase: ${error.message}`
      : 'El modo multijugador requiere configurar Supabase. También puedes jugar en solitario sin conexión.';
    setBackendReady(false, message);
  }
}

$('#player-name-input').addEventListener('input', (event) => {
  state.name = event.currentTarget.value.slice(0, 24);
  event.currentTarget.setCustomValidity('');
  scheduleLocalSave();
});

$('#category-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('#new-category-input');
  const name = input.value.trim();
  if (!name) return;
  if (state.categories.some((category) => normalizeText(category.name) === normalizeText(name))) {
    setMessage('#setup-message', 'Esa categoría ya está en la lista.');
    input.focus();
    return;
  }
  state.categories.push({ id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: name.slice(0, 28), active: true });
  input.value = '';
  setMessage('#setup-message', '');
  renderCategories();
  saveLocalState();
  input.focus();
});

$('#categories-list').addEventListener('click', (event) => {
  const toggle = event.target.closest('[data-category-toggle]');
  if (toggle) {
    const category = state.categories.find((item) => item.id === toggle.dataset.categoryToggle);
    if (!category) return;
    category.active = !category.active;
    renderCategories();
    $(`[data-category-toggle="${CSS.escape(category.id)}"]`)?.focus();
    saveLocalState();
    return;
  }
  const remove = event.target.closest('[data-category-remove]');
  if (!remove) return;
  state.categories = state.categories.filter((category) => category.id !== remove.dataset.categoryRemove);
  renderCategories();
  $('#new-category-input').focus();
  saveLocalState();
});

$('#letters-grid').addEventListener('click', (event) => {
  const button = event.target.closest('[data-letter]');
  if (!button) return;
  const letter = button.dataset.letter;
  state.enabledLetters = state.enabledLetters.includes(letter)
    ? state.enabledLetters.filter((item) => item !== letter)
    : [...state.enabledLetters, letter].sort((a, b) => LETTERS.indexOf(a) - LETTERS.indexOf(b));
  renderLetters();
  $(`[data-letter="${letter}"]`)?.focus();
  saveLocalState();
});

$('#create-room-form').addEventListener('submit', createRoom);
$('#join-room-form').addEventListener('submit', joinRoom);
$('#room-code-input').addEventListener('input', (event) => {
  event.currentTarget.value = event.currentTarget.value.toUpperCase().replace(/[^A-F0-9]/g, '').slice(0, 6);
  event.currentTarget.setCustomValidity('');
});
$('#custom-timer-input').addEventListener('input', (event) => {
  const value = event.currentTarget.value;
  if (!value) return;
  const seconds = Number(value);
  if (Number.isInteger(seconds) && seconds >= 1 && seconds <= 600) {
    state.timerSeconds = seconds;
    renderTimerButtons();
    saveLocalState();
  }
});

$('#play-inputs-list').addEventListener('input', (event) => {
  const input = event.target.closest('[data-answer-index]');
  if (input) handleAnswerInput(input);
});

$('#score-board').addEventListener('click', (event) => {
  const button = event.target.closest('[data-score-preset]');
  if (!button || !state.room.categories[Number(button.dataset.categoryIndex)]) return;
  updateAnswerScore(button.dataset.player, state.room.categories[Number(button.dataset.categoryIndex)], button.dataset.points);
});

$('#score-board').addEventListener('change', (event) => {
  const input = event.target.closest('[data-score-input]');
  if (!input || !state.room) return;
  const category = state.room.categories[Number(input.dataset.categoryIndex)];
  if (category) updateAnswerScore(input.dataset.player, category, input.value, false);
});

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  switch (button.dataset.action) {
    case 'toggle-sound':
      state.soundEnabled = !state.soundEnabled;
      updateSoundButton();
      saveLocalState();
      if (state.soundEnabled) playTone(620, 0.08);
      break;
    case 'select-letters':
      state.enabledLetters = button.dataset.select === 'all' ? [...LETTERS] : [];
      renderLetters();
      saveLocalState();
      break;
    case 'exclude-hard':
      state.enabledLetters = LETTERS.filter((letter) => !HARD_LETTERS.has(letter));
      renderLetters();
      saveLocalState();
      showToast('Se excluyeron K, Q, W, X, Y y Z.');
      break;
    case 'timer-preset':
      state.timerSeconds = Number(button.dataset.seconds);
      $('#custom-timer-input').value = '';
      renderTimerButtons();
      saveLocalState();
      break;
    case 'copy-code':
      copyAndShareCode();
      break;
    case 'start-solo':
      startSoloGame();
      break;
    case 'start-round':
    case 'next-round':
      startRound();
      break;
    case 'stop-round':
      triggerStop(false);
      break;
    case 'finish-game':
      finishGame();
      break;
    case 'leave-room':
      leaveRoom();
      break;
    case 'new-room':
      clearRoomState();
      renderSetup();
      showScreen('setup');
      break;
    case 'dismiss-orientation':
      $('#orientation-notice').dataset.dismissed = 'true';
      break;
  }
});

function initializeControls() {
  $('#create-room-form button[type="submit"]').disabled = true;
  $('#join-room-form button[type="submit"]').disabled = true;
}

window.addEventListener('pagehide', () => {
  window.clearTimeout(answerSaveTimer);
  if (state.room?.status === 'playing') {
    if (state.room.offline) {
      ownAnswerRows().forEach(mergeAnswer);
      persistOfflineGame();
      return;
    }
    const rows = ownAnswerRows();
    window.StopRoomService?.saveAnswers(rows).catch((error) => console.error('No se pudo guardar al salir.', error));
  }
});

renderInitialSetup();
initializeControls();
initialize();
