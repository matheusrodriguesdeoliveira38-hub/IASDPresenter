const assert = require('node:assert/strict');
const { test } = require('node:test');
const loadTs = require('./load-ts.cjs');

function component(name, globals = {}) {
  return loadTs(`src/modules/core/external_media/interface/${name}.vue`, {
    '../manifest.json': {}, '@/components/Window.vue': {}, '@/components/buttons/Screen.vue': {},
    '@/helpers/ExternalMedia': {}, '@/helpers/YouTube': { YOUTUBE_PLAYER_ORIGIN: 'https://www.youtube.com' }, '@/helpers/ProjectionPreferences': {},
  }, globals).default;
}

test('YouTube embeds disable captions even when the original link requests them', () => {
  const { getYouTubeEmbedUrl } = loadTs('src/helpers/YouTube.ts', {}, { URL, URLSearchParams });
  const url = getYouTubeEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&cc_load_policy=1');
  assert.equal(new URL(url).searchParams.get('cc_load_policy'), '0');
});

for (const name of ['Index', 'Popup']) {
  test(name + ' disables captions when the YouTube captions module loads later', () => {
    const frame = {};
    const calls = [];
    const context = { isYouTube: true, isClosing: false,
      $refs: { youtubeFrame: { contentWindow: frame }, popupYouTube: { contentWindow: frame } },
      sendYouTubeCommand: (...args) => calls.push(args) };
    const handle = component(name).methods.handleYouTubeMessage;
    const event = { origin: 'https://www.youtube.com', source: frame, data: { event: 'onApiChange' } };
    handle.call(context, { ...event, source: {} });
    assert.equal(calls.length, 0);
    handle.call(context, event);
    assert.equal(calls[0][0], 'unloadModule');
    assert.deepEqual(Array.from(calls[0][1]), ['captions']);
  });
}

test('new playback starts at maximum volume even after a muted or quieter item', () => {
  const { openExternalMedia } = loadTs('src/helpers/ExternalMedia.ts');
  for (const previousVolume of [0, 25, 73]) {
    const state = { 'modules.external_media.config.volume': previousVolume };
    const store = { get: key => state[key], set: (key, value) => { state[key] = value; } };
    openExternalMedia(store, { filePath: 'video.mp4' });
    assert.equal(state['modules.external_media.config'].volume, 100);
    // Liturgy fade-in can still start silently and then rise to its 100% target.
    openExternalMedia(store, { filePath: 'video.mp4', volume: 0 });
    assert.equal(state['modules.external_media.config'].volume, 0);
  }
});

test('reopening the same media creates a fresh session starting at zero', () => {
  const { openExternalMedia } = loadTs('src/helpers/ExternalMedia.ts');
  const state = {};
  const store = { get: key => state[key], set: (key, value) => { state[key] = value; } };
  openExternalMedia(store, { filePath: 'same.mp4' });
  const first = state['modules.external_media.config'].session_id;
  state['modules.external_media.config'].current_time = 98;
  openExternalMedia(store, { filePath: 'same.mp4' });
  assert.notEqual(state['modules.external_media.config'].session_id, first);
  assert.equal(state['modules.external_media.config'].current_time, 0);
  const context = { rawFilePath: 'same.mp4', currentTime: 98, progress: 44, duration: 200, $appdata: { get: () => 73 }, $nextTick() {} };
  component('Index').watch.playbackSession.call(context);
  assert.equal(context.currentTime, 0);
  assert.equal(context.progress, 0);
  assert.equal(context.duration, 0);
});

test('late playback notifications cannot republish old position after close', () => {
  const context = { isClosing: true, currentTime: 98, $appdata: { set() { assert.fail('Closed playback must not write state'); } } };
  for (const method of ['sharePlaybackPosition', 'onPlay', 'onPause', 'onLoadedMetadata']) component('Index').methods[method].call(context);
});

test('YouTube links with timestamp can explicitly start at zero', () => {
  const { getYouTubeEmbedUrl } = loadTs('src/helpers/YouTube.ts', {}, { URL, URLSearchParams });
  const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=98';
  assert.equal(new URL(getYouTubeEmbedUrl(url)).searchParams.get('start'), '98');
  assert.equal(new URL(getYouTubeEmbedUrl(url, { startSeconds: 0 })).searchParams.get('start'), null);
});

test('projection freezes its clock while the operator buffers and caps stale extrapolation', () => {
  const context = { currentTime: 10, playbackUpdatedAt: Date.now() - 60000, isPaused: false, isBuffering: true, $appdata: { get: () => 1000 } };
  const target = component('Popup').methods.getSynchronizedTargetTime;
  assert.equal(target.call(context), 10);
  context.isBuffering = false;
  assert.equal(target.call(context), 10.5);
});

test('YouTube miniplayer messages cannot overwrite the operator clock', () => {
  const frame = {};
  const context = { isYouTube: true, isClosing: false, $refs: { youtubeFrame: { contentWindow: frame } },
    currentTime: 12, duration: 100, sharePlaybackPosition() {} };
  const handle = component('Index').methods.handleYouTubeMessage;
  handle.call(context, { origin: 'https://www.youtube.com', source: {}, data: { event: 'infoDelivery', info: { currentTime: 55 } } });
  assert.equal(context.currentTime, 12);
  handle.call(context, { origin: 'https://www.youtube.com', source: frame, data: { event: 'infoDelivery', info: { currentTime: 13 } } });
  assert.equal(context.currentTime, 13);
});

test('forced projection seek waits for a YouTube time sample', () => {
  const calls = [];
  const context = { isYouTube: true, youtubeReady: true, youtubeSampleAt: 0, isPaused: true, isBuffering: false, popupYouTubeCurrentTime: 50,
    lastYouTubeSyncAt: Date.now(), getSynchronizedTargetTime: () => 0,
    sendYouTubeCommand: (...args) => calls.push(args) };
  const sync = component('Popup').methods.syncPlaybackPosition;
  sync.call(context, true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['pauseVideo']]);
  context.youtubeSampleAt = Date.now();
  sync.call(context, true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.slice(-2))), [['pauseVideo'], ['seekTo', [0, true]]]);
});

test('YouTube projection waits for a time sample and tolerates loading drift', () => {
  const calls = [];
  const context = { isYouTube: true, youtubeReady: true, isPaused: false, isBuffering: false,
    popupYouTubeCurrentTime: 0, youtubeSampleAt: 0, lastYouTubeSyncAt: 0,
    getSynchronizedTargetTime: () => 20, sendYouTubeCommand: (...args) => calls.push(args) };
  const sync = component('Popup').methods.syncPlaybackPosition;
  sync.call(context);
  assert.equal(calls.some(([command]) => command === 'seekTo'), false);
  context.youtubeSampleAt = Date.now();
  context.isBuffering = true;
  sync.call(context);
  assert.equal(calls.some(([command]) => command === 'seekTo'), false);
  context.isBuffering = false;
  context.popupYouTubeCurrentTime = 19.5;
  sync.call(context);
  assert.equal(calls.some(([command]) => command === 'seekTo'), false);
  context.popupYouTubeCurrentTime = 10;
  sync.call(context);
  assert.equal(calls.filter(([command]) => command === 'seekTo').length, 1);
  sync.call(context);
  assert.equal(calls.filter(([command]) => command === 'seekTo').length, 1);
});

test('buffering transitions do not force a seek while the follower loads', () => {
  const calls = [];
  const context = { isYouTube: true, syncPlaybackPosition: (...args) => calls.push(args) };
  component('Popup').watch.isBuffering.call(context);
  component('Popup').watch.isBuffering.call(context);
  assert.deepEqual(calls, [[false], [false]]);
  context.isYouTube = false;
  component('Popup').watch.isBuffering.call(context);
  assert.deepEqual(calls[2], [true]);
});

for (const name of ['Index', 'Popup']) {
  test(name + ' initializes YouTube once after readiness and assigns audio ownership', () => {
    const timers = new Set();
    const definition = component(name, {
      setInterval(fn) { timers.add(fn); return fn; },
      clearInterval(fn) { timers.delete(fn); },
    });
    const messages = [];
    const frame = { postMessage(message) { messages.push(JSON.parse(message)); } };
    const context = {
      ...definition.data(), isYouTube: true, isClosing: false, userPaused: false,
      isPaused: false, isBuffering: false, volume: 73, currentTime: 0,
      $refs: { youtubeFrame: { contentWindow: frame }, popupYouTube: { contentWindow: frame } },
      getSynchronizedTargetTime: () => 0,
      onPlay() { assert.fail('Readiness must not fabricate a playing event'); },
    };
    for (const method of ['initializeYouTubePlayer', 'sendYouTubeCommand']) {
      context[method] = definition.methods[method].bind(context);
    }
    definition.methods[name === 'Index' ? 'onYouTubeFrameLoad' : 'onYouTubeLoad'].call(context);
    assert.deepEqual(messages.map(message => message.event), ['listening']);
    assert.equal(timers.size, 1);
    const ready = { origin: 'https://www.youtube.com', source: frame, data: { event: 'onReady' } };
    definition.methods.handleYouTubeMessage.call(context, { ...ready, source: {} });
    assert.equal(context.youtubeReady, false);
    definition.methods.handleYouTubeMessage.call(context, ready);
    const expected = name === 'Index'
      ? ['addEventListener', 'addEventListener', 'unloadModule', 'unMute', 'setVolume', 'seekTo', 'playVideo']
      : ['addEventListener', 'addEventListener', 'unloadModule', 'mute', 'playVideo'];
    assert.deepEqual(messages.filter(message => message.event === 'command').map(message => message.func), expected);
    if (name === 'Index') assert.deepEqual(messages.find(message => message.func === 'seekTo').args, [0, true]);
    assert.deepEqual(messages.find(message => message.func === 'unloadModule').args, ['captions']);
    if (name === 'Index') assert.deepEqual(messages.find(message => message.func === 'setVolume').args, [73]);
    assert.equal(timers.size, 0);
    const count = messages.length;
    definition.methods.handleYouTubeMessage.call(context, ready);
    assert.equal(messages.length, count);
  });
}

test('YouTube projection accepts initial player delivery when onReady was missed', () => {
  for (const event of ['initialDelivery', 'infoDelivery']) {
    const definition = component('Popup');
    const frame = {};
    const commands = [];
    const context = {
      ...definition.data(), isYouTube: true, isPaused: false, isBuffering: false,
      $refs: { popupYouTube: { contentWindow: frame } },
      getSynchronizedTargetTime: () => 12,
      sendYouTubeCommand: (command, args) => commands.push([command, args]),
    };
    context.initializeYouTubePlayer = definition.methods.initializeYouTubePlayer.bind(context);
    context.syncPlaybackPosition = definition.methods.syncPlaybackPosition.bind(context);
    const message = { origin: 'https://www.youtube.com', source: frame, data: { event, info: { currentTime: 12 } } };
    definition.methods.handleYouTubeMessage.call(context, message);
    definition.methods.handleYouTubeMessage.call(context, message);
    assert.equal(context.youtubeReady, true);
    assert.equal(commands.filter(([command]) => command === 'playVideo').length, event === 'infoDelivery' ? 2 : 1);
    assert.equal(commands.filter(([command]) => command === 'mute').length, 1);
    assert.equal(commands.filter(([command]) => command === 'seekTo').length, event === 'infoDelivery' ? 1 : 0);
  }
});

test('YouTube projection waits for its first time sample before seeking', () => {
  const definition = component('Popup');
  const frame = {};
  const commands = [];
  const context = {
    ...definition.data(), isYouTube: true, isPaused: false, isBuffering: false,
    $refs: { popupYouTube: { contentWindow: frame } },
    getSynchronizedTargetTime: () => 12,
    sendYouTubeCommand: (command, args) => commands.push([command, args]),
  };
  context.initializeYouTubePlayer = definition.methods.initializeYouTubePlayer.bind(context);
  context.syncPlaybackPosition = definition.methods.syncPlaybackPosition.bind(context);
  const handle = definition.methods.handleYouTubeMessage;
  handle.call(context, { origin: 'https://www.youtube.com', source: frame, data: { event: 'onReady' } });
  assert.equal(commands.some(([command]) => command === 'seekTo'), false);
  handle.call(context, { origin: 'https://www.youtube.com', source: frame, data: { event: 'infoDelivery', info: { currentTime: 0 } } });
  assert.deepEqual(JSON.parse(JSON.stringify(commands.filter(([command]) => command === 'seekTo'))), [['seekTo', [12, true]]]);
});

test('projection cannot start or seek before its YouTube player is ready', () => {
  component('Popup').methods.syncPlaybackPosition.call({
    isYouTube: true, youtubeReady: false, getSynchronizedTargetTime: () => 0,
    sendYouTubeCommand() { assert.fail('Player is not ready'); },
  }, true);
});


test('minimizing YouTube honors the pause preference', () => {
  for (const enabled of [true, false]) {
    const calls = [];
    const state = {};
    const context = {
      isYouTube: true, userPaused: false,
      $userdata: { get: () => enabled },
      $appdata: { set: (key, value) => { state[key] = value; } },
      sendYouTubeCommand: command => calls.push(command),
      onPause: () => calls.push('publishPause'),
      getMediaEl() { assert.fail('YouTube has no native media element'); },
    };
    component('Index').methods.minimizeMedia.call(context);
    assert.deepEqual(calls, enabled ? ['pauseVideo', 'publishPause'] : []);
    assert.equal(state['modules.external_media.minimized'], true);
  }
});

test('ending an old media session cannot close the replacement session', async () => {
  let finish;
  let closes = 0;
  const context = {
    isClosing: false, playbackSession: 'old',
    $appdata: { set() {} },
    $automation: { restore: () => new Promise(resolve => { finish = resolve; }) },
    closeMedia: () => closes++,
  };
  const pending = component('Index').methods.onEnded.call(context);
  context.playbackSession = 'new';
  finish();
  await pending;
  assert.equal(closes, 0);
  const current = component('Index').methods.onEnded.call(context);
  finish();
  await current;
  assert.equal(closes, 1);
});

test('native projection stays paused during buffering across load and pause changes', () => {
  const definition = component('Popup');
  const calls = [];
  const video = { currentTime: 0, paused: true, pause() { calls.push('pause'); }, play() { calls.push('play'); return Promise.resolve(); } };
  const context = {
    isYouTube: false, isPaused: false, isBuffering: true, hasSyncedInitialTime: false,
    $refs: { popupVideo: video }, getSynchronizedTargetTime: () => 4,
    $nextTick: callback => callback(),
  };
  for (const name of ['syncPlaybackPosition', 'playProjectedVideo']) context[name] = definition.methods[name].bind(context);
  definition.methods.onCanPlay.call(context);
  definition.watch.isPaused.call(context, false);
  assert.deepEqual(calls, ['pause', 'pause']);
  assert.equal(video.currentTime, 4);
  context.isBuffering = false;
  definition.watch.isBuffering.call(context);
  assert.deepEqual(calls, ['pause', 'pause', 'play']);
});


test('network stalls only buffer the projection when future media data is unavailable', () => {
  const definition = component('Index');
  for (const readyState of [0, 1, 2, 3, 4]) {
    const state = {};
    const context = {
      isClosing: false, getMediaEl: () => ({ readyState }),
      $appdata: { set: (key, value) => { state[key] = value; } },
    };
    context.onWaiting = definition.methods.onWaiting.bind(context);
    definition.methods.onStalled.call(context);
    assert.equal(state['modules.external_media.config.is_buffering'], readyState < 3 ? true : undefined);
    definition.methods.onWaiting.call(context);
    assert.equal(state['modules.external_media.config.is_buffering'], true);
  }
});
