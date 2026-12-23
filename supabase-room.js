(() => {
  let client;
  let userId;
  let roomChannel;

  function requireData(result) {
    if (result.error) throw result.error;
    return result.data;
  }

  function firstRow(data) {
    return Array.isArray(data) ? data[0] : data;
  }

  async function connect() {
    const config = window.STOP_CONFIG || {};
    if (!config.supabaseUrl || !config.supabaseAnonKey) {
      throw new Error('Falta configurar la URL y la clave pública de Supabase.');
    }
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      throw new Error('No se pudo cargar el cliente de Supabase. Revisa tu conexión a internet.');
    }

    client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
    });
    let result = requireData(await client.auth.getSession());
    if (!result.session) {
      result = requireData(await client.auth.signInAnonymously());
    }
    userId = result.session?.user?.id || result.user?.id;
    if (!userId) throw new Error('Supabase no devolvió una sesión de jugador.');
    return userId;
  }

  async function createRoom({ name, categories, letters, timerSeconds }) {
    const data = requireData(await client.rpc('create_stop_room', {
      p_name: name,
      p_categories: categories,
      p_letters: letters,
      p_timer_seconds: timerSeconds
    }));
    return firstRow(data);
  }

  async function joinRoom({ code, name }) {
    const data = requireData(await client.rpc('join_stop_room', {
      p_code: code,
      p_name: name
    }));
    return firstRow(data);
  }

  async function fetchSnapshot(roomId) {
    const [roomResult, playersResult, answersResult] = await Promise.all([
      client.from('stop_rooms').select('*').eq('id', roomId).single(),
      client.from('stop_players').select('room_id,user_id,name,joined_at').eq('room_id', roomId).order('joined_at'),
      client.from('stop_answers').select('room_id,round_number,player_id,category,answer,points,updated_at').eq('room_id', roomId).order('round_number')
    ]);
    return {
      room: requireData(roomResult),
      players: requireData(playersResult),
      answers: requireData(answersResult)
    };
  }

  async function saveAnswers(rows) {
    if (!rows.length) return [];
    return requireData(await client.from('stop_answers')
      .upsert(rows, { onConflict: 'room_id,round_number,player_id,category' })
      .select('room_id,round_number,player_id,category,answer,points,updated_at'));
  }

  async function updateScores(rows) {
    return Promise.all(rows.map(async (row) => requireData(await client.from('stop_answers')
      .update({ points: row.points })
      .eq('room_id', row.room_id)
      .eq('round_number', row.round_number)
      .eq('player_id', row.player_id)
      .eq('category', row.category)
      .select('room_id,round_number,player_id,category,answer,points,updated_at')
      .single())));
  }

  async function updateRoom(roomId, changes) {
    return requireData(await client.from('stop_rooms')
      .update(changes)
      .eq('id', roomId)
      .select('*')
      .single());
  }

  async function startRound(roomId, letter) {
    const data = requireData(await client.rpc('start_stop_room_round', {
      p_room_id: roomId,
      p_letter: letter
    }));
    return firstRow(data);
  }

  async function stopRound(roomId) {
    return requireData(await client.rpc('stop_stop_room_round', { p_room_id: roomId }));
  }

  async function leaveRoom(roomId) {
    requireData(await client.from('stop_players')
      .delete()
      .eq('room_id', roomId)
      .eq('user_id', userId));
  }

  function subscribe(roomId, onChange, onStatus) {
    unsubscribe();
    roomChannel = client.channel(`stop-room:${roomId}`, {
      config: { presence: { key: userId } }
    });
    roomChannel
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stop_rooms', filter: `id=eq.${roomId}` }, onChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stop_players', filter: `room_id=eq.${roomId}` }, onChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stop_answers', filter: `room_id=eq.${roomId}` }, onChange)
      .on('presence', { event: 'sync' }, onChange)
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          try {
            const result = await roomChannel.track({ user_id: userId, joined_at: new Date().toISOString() });
            if (result !== 'ok') onStatus(new Error('No se pudo anunciar la conexión de este jugador.'));
          } catch (error) {
            onStatus(error);
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          onStatus(new Error('Se perdió la conexión en tiempo real con la sala.'));
        }
      });
  }

  function getOnlineIds() {
    if (!roomChannel) return [];
    return [...new Set(Object.values(roomChannel.presenceState())
      .flatMap((presences) => presences.map((presence) => presence.user_id))
      .filter(Boolean))];
  }

  function unsubscribe() {
    if (!client || !roomChannel) return;
    client.removeChannel(roomChannel);
    roomChannel = null;
  }

  window.StopRoomService = {
    connect,
    createRoom,
    joinRoom,
    fetchSnapshot,
    saveAnswers,
    updateScores,
    updateRoom,
    startRound,
    stopRound,
    leaveRoom,
    subscribe,
    unsubscribe,
    getOnlineIds,
    get userId() { return userId; }
  };
})();
