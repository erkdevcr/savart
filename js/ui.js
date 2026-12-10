/* ============================================================
   Savart — UI module
   DOM manipulation, view routing, component rendering
   ============================================================
   Views (screens):
   - login    : full-screen login (no auth)
   - home     : Pinned + Recents + Top played
   - browse   : Folder browser (Examinar)
   - search   : Search screen
   - library  : Playlists / Songs / Artists tabs
   - settings : Ajustes
   - eq       : Ecualizador (overlay)

   Mini-player updates happen via updateMiniPlayer().
   Context menu is managed by showContextMenu() / hideContextMenu().
   ============================================================ */

const UI = (() => {

  /* ── Current state ──────────────────────────────────────── */
  let _currentView   = null;
  let _currentLang   = 'es';

  /* ── i18n strings ────────────────────────────────────────── */
  const STRINGS = {
    es: {
      // ── Navigation ─────────────────────────────────────────
      home:      'Inicio',
      browse:    'Examinar',
      search:    'Buscar',
      library:   'Biblioteca',
      history:   'Historial',
      settings:  'Ajustes',
      nav_radio: 'Radio',
      // ── Login ──────────────────────────────────────────────
      login_tagline: 'Tu música de Google Drive,\ndonde quieras.',
      login_btn: 'Continuar con Google',
      // ── Home sections ──────────────────────────────────────
      now_playing: 'REPRODUCIENDO AHORA',
      pinned:    'Fijadas',
      recents:          'Recientes',
      recents_folders:  'Carpetas recientes',
      recents_songs:    'Canciones recientes',
      recent_playlists: 'Playlists recientes',
      top_played:       'Más reproducidas',
      stations:         'Emisoras',
      // ── Home empty states ──────────────────────────────────
      empty_pinned:          'Fija carpetas desde el menú ··· para verlas aquí.',
      empty_recents_folders: 'Las carpetas que abras aparecerán aquí.',
      empty_recents_songs:   'Las canciones que escuches aparecerán aquí.',
      empty_top_played:      'Tus canciones más reproducidas aparecerán aquí.',
      empty_history:         'Las canciones que escuches aparecerán aquí.',
      empty_stations:        'Agrega una emisora a favoritos para verla aquí.',
      home_cta_browse:       'Examinar tu Drive',
      show_all:              'Ver todo',
      // ── General labels ─────────────────────────────────────
      folders:   'Carpetas',
      songs:     'Canciones',
      playlists: 'Playlists',
      artists:   'Artistas',
      no_results:'Sin resultados',
      loading:   'Cargando…',
      empty_folder: 'Carpeta vacía',
      format_unsupported: 'Formato no compatible',
      // ── Context menu ───────────────────────────────────────
      ctx_play:           'Reproducir',
      ctx_go_to_artist:   'Ir al artista',
      ctx_artist_radio:   'Radio artista',
      ctx_go_to_album:    'Ir al álbum',
      ctx_go_to_folder:    'Ir a carpeta de Drive',
      ctx_send_to_scan:      'Enviar a escáner',
      ds_send_scan_title:    'Escaneo en curso',
      ds_send_scan_running:  'en curso',
      ds_send_scan_paused:   'pausado',
      ds_send_scan_desc:          'El escaneo está {state}. ¿Deseas detenerlo y enviar "{name}" al escáner?',
      ds_send_scan_pending_title: 'Datos incompletos',
      ds_send_scan_pending_desc:  'Hay {count} carpeta(s) con datos incompletos. Resuélvelas primero o descártalas para cargar "{name}".',
      ds_send_scan_discard_send:  'Descartar y enviar',
      ds_send_stop_and_send:      'Detener y enviar',
      ctx_add_fav_folder: 'Añadir a favoritos',
      ctx_pin_to_home:    'Agregar a inicio',
      ctx_radio_add_fav:    'Añadir a favoritos',
      ctx_radio_remove_fav: 'Quitar de favoritos',
      ctx_radio_restore:    'Restaurar',
      ctx_unpin_from_home:'Eliminar de inicio',
      ctx_remove_from_pl:    'Eliminar de playlist',
      ctx_remove_top_played: 'Quitar de más reproducidas',
      ctx_rename:         'Renombrar',
      ctx_delete:         'Eliminar',
      ctx_pl_duplicate:   'Duplicar playlist',
      ctx_pl_copy_to:     'Copiar canciones a…',
      ctx_remove_history: 'Borrar del historial',
      ctx_mark_fav:       'Marcar favorita',
      radio_search_placeholder: 'Buscar emisora…',
      radio_live:               'EN VIVO',
      radio_tab_favorites:      'Favoritas',
      radio_tab_deleted:        'Borradas',
      radio_tab_recordings:     'Grabaciones',
      empty_radio_recordings:   'Aún no hay grabaciones. Graba una emisora desde el reproductor.',
      empty_radio_recordings_station: 'Esta emisora no tiene grabaciones.',
      ctx_radio_view_recordings:'Ver grabaciones',
      ctx_radio_rec_delete:     'Eliminar grabación',
      toast_radio_rec_renamed:  'Grabación renombrada',
      toast_radio_rec_rename_failed: 'No se pudo renombrar la grabación',
      radio_rec_filter_label:   'Emisora',
      toast_radio_rec_deleted:  'Grabación enviada a la papelera de Drive',
      toast_radio_rec_delete_failed: 'No se pudo eliminar la grabación',
      empty_radio_favorites:    'Aún no tienes emisoras favoritas.',
      empty_radio_deleted:      'No hay emisoras borradas.',
      toast_radio_fav_added:    'Añadida a favoritos',
      toast_radio_fav_removed:  'Quitada de favoritos',
      toast_radio_removed:      'Emisora eliminada',
      toast_radio_pin_added:    'Fijada en inicio',
      toast_radio_pin_removed:  'Quitada de inicio',
      toast_radio_restored:     'Emisora restaurada',
      toast_radio_no_queue:     'No se puede agregar a la cola mientras suena una emisora de radio',
      toast_radio_no_speed_eq:  'Velocidad y EQ no están disponibles con una emisora de radio',
      toast_sd_no_eq:           'El EQ no está disponible con canciones de Soundrop',
      radio_rec_btn:            'Grabar',
      radio_rec_title:          'Grabar emisora',
      radio_rec_from_now:       'Desde ahora',
      radio_rec_from_now_sub:   'Empieza a grabar a partir de este momento',
      radio_rec_from_start:     'Desde que sintonicé',
      radio_rec_from_start_sub: 'Aún no hay audio acumulado',
      radio_rec_includes:       'Incluye lo ya acumulado:',
      radio_rec_recording:      'Grabando',
      radio_rec_stop:           'Detener y guardar',
      radio_rec_discard:        'Descartar',
      radio_rec_note:           'Se guarda en tu Drive › Grabaciones de radio',
      toast_radio_rec_unavailable: 'Esta emisora no permite grabar (sin buffer disponible)',
      toast_radio_rec_started:  'Grabando…',
      toast_radio_rec_saving:   'Guardando grabación en Drive…',
      toast_radio_rec_saved:    'Grabación guardada en Drive › Grabaciones de radio',
      toast_radio_rec_failed:   'No se pudo subir a Drive — se descargó al dispositivo',
      toast_radio_rec_empty:    'No hay audio grabado todavía',
      toast_radio_rec_discarded:'Grabación descartada',
      // ── Queue actions ──────────────────────────────────────
      play_next: 'A continuación',
      play_after:'Después',
      add_to_pl: 'Agregar a playlist',
      pin_folder:'Fijar carpeta',
      unpin_folder:'Quitar de fijadas',
      add_fav:   'Marcar favorita',
      remove_fav:'Quitar de favoritas',
      // ── Queue panel ────────────────────────────────────────
      queue_title:      'Cola',
      queue_previous:   'Anteriores',
      queue_now_playing:'Reproduciendo ahora',
      queue_upcoming:   'A continuación',
      queue_empty:      'Cola vacía',
      // ── Library ────────────────────────────────────────────
      lib_albums:        'Álbumes',
      lib_favorites:     'Favoritos',
      lib_new_playlist:  'Nueva playlist',
      lib_no_favorites:  'Sin favoritas aún.\nToca ♥ en cualquier canción.',
      lib_playlist_empty:'Esta playlist está vacía.\nAgrega canciones desde el menú de contexto.',
      lib_no_artists:    'Sin artistas aún.',
      lib_artist_fav:    'Artista favorito',
      // ── Playlist sort ──────────────────────────────────────
      pl_sort_recent:  'Reciente',
      // ── Browse ─────────────────────────────────────────────
      browse_back: 'Atrás',
      // ── Search ─────────────────────────────────────────────
      search_placeholder: 'Canciones, carpetas…',
      search_here: 'Aquí',
      // ── Session / auth ─────────────────────────────────────
      login_tagline_1:  'Tu música de Google Drive,',
      login_tagline_2:  'donde quieras.',
      login_reconnecting: 'Reconectando…',
      login_btn:        'Continuar con Google',
      login_offline_btn: 'Entrar sin conexión',
      // v3.5.641 (audit S6): el texto decía "solo lectura", pero la app pide el scope
      // drive.file y genuinamente crea/renombra/mueve/elimina archivos (Soundrop, deep
      // scan, edición de metadata) — la copia ahora refleja el acceso real.
      login_disclaimer: 'Al continuar, Savart accederá a los archivos de Google Drive que crees o abras con la app.',
      session_expiring: 'La sesión expirará pronto.',
      renew:     'Renovar',
      logout:    'Cerrar sesión',
      // ── Stats ──────────────────────────────────────────────
      reproductions: 'reproducciones',
      cached:    'En caché',
      // ── Filters ────────────────────────────────────────────
      filter_all:   'Todo',
      filter_songs: 'Canciones',
      play_results: 'Reproducir resultados',
      filter_folders: 'Carpetas',
      // ── Settings sections ──────────────────────────────────
      settings_playback:    'Reproducción',
      settings_eq:          'Ecualizador',
      settings_eq_12band:   '12 bandas',
      settings_open_eq:     'Abrir EQ',
      settings_tempo:       'Tempo',
      settings_sleep_timer: 'Sleep timer',
      settings_library:     'Biblioteca',
      settings_root_folder: 'Carpeta raíz',
      settings_storage:     'Almacenamiento',
      settings_cache:       'Caché',
      settings_cache_limit:    'Límite de caché',
      settings_clear_cache:    'Borrar caché',
      settings_clear_home:      'Limpiar home',
      settings_clear_home_desc: 'Borra datos de uso del home. No afecta tus archivos en Drive.',
      settings_clear_selected:  'Limpiar seleccionados',
      settings_clearing:        'Limpiando…',
      settings_clear_hint:      'Esto puede tomar unos cuantos segundos',
      settings_normalizer_desc: 'Borra los gains guardados de todas las canciones. Cada canción será re-analizada la próxima vez que se reproduzca.',
      settings_reset_norm_btn:  'Resetear gains del normalizer',
      settings_resetting_norm:  'Reseteando…',
      settings_reset_norm_ok:   (n) => `Gains reseteados (${n} canciones). Se re-analizarán al reproducirse.`,
      settings_reset_norm_err:  'Error al resetear gains',
      settings_db_status:      'Estado de la DB',
      settings_db_status_desc: 'Archivos sincronizados en Drive',
      settings_db_view:        'Ver',
      db_total:                'Total',
      settings_account:       'Cuenta y caché',
      settings_youtube:       'YouTube',
      settings_youtube_desc:  'Conecta tu cuenta de YouTube para importar tus playlists.',
      settings_yt_not_connected: 'No conectado',
      settings_yt_connect:    'Conectar',
      settings_yt_disconnect: 'Desconectar',
      settings_yt_sync_now:   'Sincronizar ahora',
      settings_yt_sync_btn:   'Sincronizar',
      settings_yt_logout_keep:'¿Conservar las playlists de YouTube?',
      settings_yt_keep:       'Conservar',
      settings_yt_delete:     'Eliminar',
      yt_linked_here:         'Tu app Savart está vinculada a la cuenta de YouTube de %s',
      yt_linked_elsewhere:    'Tu app Savart está vinculada a la cuenta de YouTube de %s en otro dispositivo. Para mantener la sincronización de tus playlists de YouTube, debes loguearte aquí también con la misma cuenta.',
      yt_change_account:      'Conectar otra cuenta',
      yt_change_title:        'Cambiar cuenta de YouTube',
      yt_change_msg:          'Tus playlists de YouTube desaparecerán. Los archivos descargados se conservarán.\n¿Continuar?',
      yt_change_confirm:      'Cambiar cuenta',
      yt_forced_logout_toast: 'La cuenta de YouTube fue desconectada desde otro dispositivo.',
      settings_appearance:    'Apariencia',
      settings_language:      'Idioma',
      settings_theme:       'Tema de la aplicación',
      settings_accent:      'Color de acento',
      settings_aura_bg:     'Fondo',
      settings_aura_glass:  'Vidrio',
      theme_blue:           'Azul Savart',
      theme_purple:         'Púrpura Nébula',
      theme_green:          'Esmeralda',
      theme_amber:          'Ámbar Dorado',
      theme_crimson:        'Carmesí',
      theme_cyan:           'Cian Ártico',
      settings_text_size:   'Tamaño de texto',
      settings_bot:              'Asistente IA',
      settings_bot_enabled:      'Activar el bot',
      settings_bot_enabled_desc: 'Muestra el botón flotante del asistente',
      settings_bot_speak:        'Respuestas habladas',
      settings_bot_speak_desc:   'El bot responde en voz alta cuando le hablas',
      settings_bot_voice:        'Comandos de voz',
      settings_bot_voice_desc:   'Desactívalos para usar el bot solo por escrito',
      settings_bot_lang:         'Idioma del bot',
      settings_bot_lang_desc:    'Voz, reconocimiento y respuestas. Automático sigue el idioma de la app',
      settings_bot_lang_auto:    'Automático',
      settings_bot_color:        'Color y forma',
      settings_bot_color_desc:   'Elige la forma y el color del bot',
      bot_shape_label:           'Forma',
      bot_color_label:           'Color',
      bot_color_accept:          'Aceptar',
      settings_bot_automic:      'Micrófono al tocar el bot',
      settings_bot_automic_desc: 'Escucha apenas tocas el bot. Si lo desactivas, usa el botón del micrófono dentro del panel',
      ai_placeholder:            '¿Qué quieres escuchar?',
      ai_listening:              'Escuchando',
      ai_mic_denied:             'No pude usar el micrófono — escribe tu consulta',
      ai_no_speech:              'No te escuché — habla de nuevo o escribe',
      ai_spoken_error:           'Tuve un problema con eso.',
      ai_mic_waiting:            'Esperando permiso del micrófono',
      ai_mic_none:               'No encontré un micrófono — escribe tu consulta',
      ai_voice_unsupported:      'Este navegador no ofrece reconocimiento de voz (Brave lo desactiva) — escribe tu consulta',
      settings_account:     'Cuenta',
      settings_drive_linked:'Google Drive vinculado',
      // ── Settings library rows ──────────────────────────────
      settings_update_lib:      'Actualizar biblioteca',
      settings_update_lib_desc: 'Detecta archivos nuevos o eliminados en Drive',
      settings_drive_index:     'Índice de búsqueda',
      btn_rebuild:              'Reconstruir',
      idx_none:                 'Aún no se ha creado',
      idx_building:             'Creando índice… {n} elementos',
      idx_ready:                '{n} elementos',
      idx_error:                'No se pudo completar; se reintentará',
      idx_just_now:             'actualizado ahora',
      idx_min_ago:              'actualizado hace {n} min',
      idx_hr_ago:               'actualizado hace {n} h',
      idx_day_ago:              'actualizado hace {n} d',
      idx_toast_ready:          'Índice de búsqueda listo — {n} elementos',
      settings_scan_folder:     'Escanear carpeta',
      settings_scan_folder_desc:'Elige una carpeta específica de Drive para escanear',
      settings_deep_scan:       'Escaneo y edición',
      settings_deep_scan_desc:  'Detecta canciones sin metadatos y permite editarlos',
      // ── EQ ────────────────────────────────────────────────
      eq_preamp:       'Pre-amp',
      eq_balance:      'Balance',
      eq_balance_center: 'Centro',
      eq_reset_btn:    'Resetear',
      eq_my_presets:      'Mis presets',
      eq_save_current:    'Guardar actual',
      eq_group_bars:      'Agrupar barras',
      eq_custom_presets:  'Ajustes personalizados',
      speed_pin_label:    'Guardar para esta canción',
      speed_reset:        'Restablecer',
      sort_album:         'Álbum',
      sort_artist:        'Artista',
      eq_preset_flat:  'Plano',
      eq_preset_classical: 'Clásica',
      normalizer:      'Normalizador',
      live_gain:       'Ganancia dinámica',
      eq_precision:    'Precisión',
      eq_prec_done:    'Listo',
      // ── Player badges ─────────────────────────────────────
      badge_speed:     'vel.',
      badge_norm:      'gan.',
      // ── Misc buttons ──────────────────────────────────────
      btn_update:  'Actualizar',
      btn_pick:    'Elegir',
      btn_open:    'Abrir',
      btn_open_tab: 'Abrir en pestaña',
      ds_tab_scan: 'Escaneo',
      // ── Player actions ─────────────────────────────────────
      player_queue:       'Cola',
      player_speed:       'Velocidad',
      player_timer:       'Tiempo',
      player_lyrics:      'LETRA',
      player_video_show:  'Ver video',
      player_video_hide:  'Ver miniatura',
      player_video_fill:  'Ancho completo',
      player_video_orig:  'Tamaño original',
      player_show_album:  'MOSTRAR ÁLBUM',
      lyrics_loading:     'Buscando letra…',
      lyrics_not_found:   'Letra no encontrada',
      // ── Playlist picker ────────────────────────────────────
      pl_picker_search: 'Busca una playlist',
      pl_picker_name:   'Nombre de la playlist',
      // ── Toast messages ─────────────────────────────────────
      toast_session_expired:    'Sesión expirada — renueva tu sesión',
      toast_folder_error:       'Error al cargar la carpeta',
      toast_folder_unavailable: 'Carpeta no disponible',
      toast_folder_open_error:  'No se pudo abrir la carpeta',
      toast_offline_on:         'Modo offline activado',
      toast_offline_off:        'Modo offline desactivado',
      toast_folder_offline:     'Carpeta no disponible sin conexión',
      offline_stale_cache:      'Contenido en caché — puede estar desactualizado',
      toast_added_fav:          'Marcada como favorita ♥',
      toast_removed_fav:        'Quitada de favoritas',
      toast_removed_history:       'Eliminado del historial',
      toast_removed_top_played:    'Quitada de más reproducidas',
      toast_no_playable:        'No hay canciones reproducibles',
      toast_playlist_empty:     'Playlist vacía',
      toast_playlist_error:     'Error al abrir playlist',
      toast_playlist_play_error:'Error al reproducir playlist',
      toast_queue_error:        'Error al cargar carpeta',
      toast_pl_add_error:       'Error al agregar a playlist',
      toast_pl_create_error:    'Error al crear la playlist',
      toast_pl_remove_error:    'Error al eliminar',
      toast_pl_load_error:      'Error al cargar playlists',
      toast_removed_pl:         'Canción eliminada de la playlist',
      toast_no_folder:          'No hay carpeta disponible',
      toast_folder_no_songs:    'No hay canciones reproducibles en esta carpeta',
      toast_queue_synced:       'Cola retomada del otro dispositivo',
      toast_added_to_pl:        'Agregada a',
      toast_pl_created:         'Playlist creada y canción agregada',
      toast_cache_cleared:      'Caché borrada',
      toast_sleep_stopped:      'Sleep timer: reproducción detenida',
      toast_back_error:         'No se pudo navegar a la carpeta anterior',
      // ── Native dialog prompts ──────────────────────────────
      prompt_rename_playlist:   'Nuevo nombre:',
      confirm_delete_playlist:  '¿Eliminar',
      confirm_logout:           '¿Cerrar sesión?',
      prompt_sleep_mins:        'Minutos:',
      prompt_eq_preset_name:    'Nombre del preset:',
      eq_save_preset_title:     'Guardar preset de EQ',
      prompt_eq_preset_default: 'Mi preset',
      prompt_playlist_name:     'Nombre de la playlist:',
      prompt_playlist_default:  'Nueva playlist',
      // ── Button states ──────────────────────────────────────
      save_btn:             'Guardar',
      saving:               'Guardando…',
      saved_ok:             '✓ Guardado',
      cancel_btn:           'Cancelar',
      confirm_btn:          'Confirmar',
      // ── Inline counts (lowercase) ──────────────────────────
      lbl_song:             'canción',
      lbl_songs:            'canciones',
      lbl_item:             'elemento',
      lbl_items:            'elementos',
      lbl_folder_s:         'carpeta',
      lbl_folders_s:        'carpetas',
      lbl_songs_updated:    'canciones actualizadas',
      // ── Edit controls ──────────────────────────────────────
      edit_tracks_btn:      '✎ Editar canciones',
      edit_tracks_done:     '✓ Listo',
      // ── Search states ──────────────────────────────────────
      searching:            'Buscando…',
      search_error:         'Error al buscar. Inténtalo de nuevo.',
      sw_update_ready:      'Nueva versión disponible — toca para actualizar',
      // ── Deep scan controls ─────────────────────────────────
      scan_btn_start:       'Iniciar escaneo',
      scan_btn_pause:       'Pausar',
      scan_btn_resume:      'Continuar',
      scan_btn_stop:        'Detener',
      scan_btn_stopping:    'Deteniendo…',
      ds_reset_btn:              'Restablecer',
      ds_reset_confirm_title:    'Restablecer originales',
      ds_reset_confirm_body:     '¿Restablecer todos los metadatos de las carpetas escaneadas? Se eliminarán portadas, ediciones manuales y cualquier dato guardado. Esta acción no se puede deshacer.',
      ds_reset_confirm_ok:       'Restablecer',
      ds_resetting:              'Restableciendo…',
      ds_apply_cover_btn:   'Aplicar a canciones',
      ds_applying_cover:    'Aplicando…',
      ds_applied_cover:     '✓ Aplicado',
      ctx_ds_remove_from_list: 'Quitar de la lista',
      ctx_ds_reset_row:        'Restablecer originales',
      scan_status_ready:    'Listo',
      scan_status_paused:   'En pausa',
      scan_status_done:     'Completado',
      scan_status_scanning: 'Escaneando…',
      scan_status_stopped:  'Detenido',
      scan_status_crashed:  'Interrumpido',
      scan_log_empty:       'Inicia un escaneo para ver el registro aquí…',
      scan_no_subfolders:   'Sin subcarpetas',
      scan_no_folders:      'Sin carpetas para mostrar aún.',
      scan_none_complete:   'Ninguna carpeta completamente etiquetada aún.',
      scan_none_skipped:    'Ninguna carpeta saltada aún.',
      nav_scan:             'Escanear Editar',
      ds_open_folder_btn:   'Abrir carpeta',
      ds_change_folder_btn: 'Cambiar carpeta',
      ds_no_songs:          'No se encontraron canciones para este álbum',
      lbl_col_name:         'Nombre',
      lbl_tipo:             'Tipo',
      scan_lbl_scanned:     'Escaneadas',
      scan_lbl_complete:    'Completas',
      scan_lbl_missing:     'Sin datos',
      scan_lbl_remaining:   'Restantes',
      scan_lbl_estimated:   'Estimado',
      // ── Deep scan — artists ────────────────────────────────
      ds_loading_artists:   'Cargando artistas…',
      ds_no_artists:        'No hay artistas en la biblioteca aún.',
      ds_error_artists:     'Error al cargar artistas.',
      ds_all_have_photo:    'Todos los artistas tienen foto.',
      ds_add_artist_url:    'Agregar URL de foto',
      ds_edit_artist_url:   'Editar URL de foto',
      ds_artist_url_title:  'URL de foto del artista',
      ds_artists_search:    'Buscar artista…',
      // ── Repeat mode ────────────────────────────────────────
      repeat_off:           'Sin repetición',
      repeat_all:           'Repetir todo',
      repeat_one:           'Repetir esta canción',
      // ── Pinning ────────────────────────────────────────────
      item_type_folder:     'Carpeta',
      item_type_song:       'Canción',
      toast_pinned:         'fijada en Inicio',
      toast_unpinned:       'quitada de Inicio',
      // ── Toasts ─────────────────────────────────────────────
      toast_rescan_start:   'Rescaneando álbum…',
      toast_rescan_folder:  'Rescaneando carpeta…',
      toast_rescan_done:    'Rescan completado',
      toast_rescan_none:    'Sin álbumes visibles para rescanear',
      toast_audio_error:    'Error de reproducción',
      toast_download_error: 'Error al descargar la canción',
      toast_sd_saved:       '✓ Guardado en Drive · Soundrop',
      toast_sd_save_error:  'Error al guardar en Drive',
      toast_clear_error:    'Error al limpiar',
      toast_lib_error:      'Error al actualizar la biblioteca',
      toast_type_error:     'Error al cambiar tipo',
      toast_shuffle_on:     'Aleatorio activado',
      toast_shuffle_off:    'Aleatorio desactivado',
      toast_photo_saved:    'Foto guardada',
      toast_photo_deleted:  'Foto eliminada',
      toast_save_error:     'Error al guardar',
      toast_preset_loaded:  'cargado',
      toast_preset_updated: 'actualizado',
      toast_preset_deleted: 'eliminado',
      eq_del_title:         'Eliminar preset',
      eq_del_msg:           '¿Eliminar el preset',
      eq_del_confirm:       'Eliminar',
      pl_del_title:         'Eliminar playlist',
      pl_del_msg:           '¿Eliminar la playlist',
      pl_del_confirm:       'Eliminar',
      rescan_confirm_msg:   'álbumes serán rescaneados. Este proceso puede tardar varios minutos. ¿Deseas continuar?',
      // ── Deep scan HTML labels ──────────────────────────────
      ds_folder_label:      'Carpeta:',
      ds_change_btn:        'Cambiar',
      ds_all_btn:           'Todas',
      ds_with_photo:        'con foto',
      ds_without_photo:     'sin foto',
      ds_total_lbl:         'total',
      ds_only_no_photo:     'Solo sin foto',
      ds_open_artists:      'Abre este panel para cargar artistas…',
      ds_select_folder:     'Seleccionar carpeta',
      ds_select_btn:        'Seleccionar esta carpeta',
      ds_scan_skipped:      'Saltadas',
      // ── Sleep timer ────────────────────────────────────────
      sleep_timer_title:    'Sleep Timer',
      sleep_custom:         'Personalizado',
      sleep_off:            'Off',
      sleep_mins_unit:      'minutos',
      // ── Boot loading ───────────────────────────────────────
      boot_loading:         'Cargando datos de la nube…',
      // ── Rescan modals ──────────────────────────────────────
      ds_rescan_title:      'Rescanear álbumes',
      ds_rescan_skip_lbl:   'Ignorar ya escaneadas',
      ds_rescan_skip_desc:  'Solo procesa carpetas nuevas o no visitadas',
      ds_rescan_all_lbl:    'Volver a escanear todo',
      ds_rescan_all_desc:   'Incluye carpetas previamente escaneadas',
      ds_already_scanned:      'Carpeta ya escaneada',
      ds_rescan_prompt:        'Esta carpeta contiene subcarpetas escaneadas anteriormente. ¿Qué deseas hacer?',
      ds_rescan_folder_prompt: 'La carpeta "{name}" fue escaneada anteriormente. ¿Qué deseas hacer?',
      ds_err_scan_folder:      'Error al escanear la carpeta',
      rescan_btn:           'Rescanear',
      rescan_stop_btn:      'Detener',
      rescan_stopping_btn:  'Deteniendo…',
      toast_rescan_stopped: 'Rescan detenido',
      rescan_manual_warn:   'tienen datos editados manualmente que serán reemplazados al rescanear.',
      rescan_manual_warn_single: 'tiene datos editados manualmente que serán reemplazados al rescanear.',
      // ── Collections / Albums ───────────────────────────────
      ctx_go_to_collection:    'Ir a la colección',
      lbl_rescanned:           'Rescaneada',
      lbl_manual_edit:         'Ajuste manual',
      ctx_move_to_albums:      'Mover a Álbumes',
      ctx_move_to_collections: 'Mover a Colecciones',
      ctx_edit_song:           'Editar canción',
      ctx_edit_album:          'Editar álbum',
      ctx_edit_collection:     'Editar colección',
      btn_reset_id3:           'Resetear ID3',
      btn_resetting:           'Reseteando…',
      toast_reset_id3_done:    'canciones reseteadas a ID3',
      lbl_collection:          'Colección',
      lbl_album_chip:          'Álbum',
      ds_convert_to_col:       'Convertir a Colección',
      ds_convert_to_album:     'Convertir a Álbum',
      lbl_name:                'Nombre',
      lbl_title:               'Título',
      lbl_artist:              'Artista',
      lbl_album:               'Álbum',
      lbl_year:                'Año',
      lbl_year_ph:             '2024',
      lbl_cover_url:           'Cover URL',
      lbl_apply_to_all:        'Aplicar a todas',
      lbl_embedded_cover:      '(Cover Embebida)',
      toast_moved_to_albums:      'Movido a Álbumes',
      toast_moved_to_collections: 'Movido a Colecciones',
      toast_cleared:              'Limpiado ✓',
      toast_download_start:       'Descargando…',
      toast_download_done:        'Descargado ✓',
      toast_download_error:       'Error al descargar',
      ctx_sd_download:            'Guardar en Drive',
      ctx_download:               'Descargar',
      ctx_download_zip:           'Descargar ZIP',
      zip_preparing:              'Preparando ZIP…',
      zip_progress:               'ZIP · {n}/{total} canciones',
      zip_building:               'Armando el ZIP…',
      zip_cancel:                 'Cancelar',
      zip_cancelling:             'Cancelando…',
      zip_cancelled:              'Descarga ZIP cancelada',
      zip_done:                   'ZIP listo · {n} canciones ✓',
      zip_done_partial:           'ZIP listo · {n} canciones ({f} fallaron)',
      zip_error:                  'Error al crear el ZIP',
      zip_busy:                   'Ya hay un ZIP en curso',
      zip_too_big:                'La carpeta es muy grande para un ZIP (máx. 200 MB)',
      zip_limit_title:            'Carpeta muy grande para un ZIP',
      zip_limit_body:             'Esta carpeta tiene {n} canciones y pesa {size}. El ZIP admite hasta {max}.',
      zip_limit_heaviest:         'Las más pesadas:',
      zip_limit_partial:          'Se pueden descargar {k} de las {n} canciones ({size}).',
      zip_limit_none:             'Ninguna canción cabe en el límite.',
      zip_limit_accept:           'Descargar {k}',
      ctx_soundrop_delete:        'Eliminar',
      ctx_soundrop_delete_confirm:'¿Eliminar',
      ctx_soundrop_deleted:       'Eliminado de Soundrop',
      ctx_soundrop_delete_error:  'Error al eliminar',
      ctx_soundrop_move:          'Mover a…',
      sd_move_title:              'Mover a',
      sd_move_new_ph:             'Nueva carpeta…',
      sd_move_create:             'Crear',
      sd_move_loading:            'Cargando carpetas…',
      sd_move_done:               'Movida a',
      sd_move_error:              'Error al mover',
      sd_move_btn:                'Mover',
      sd_move_same:               'Ya está en esa carpeta',
      sd_move_empty:              '(sin subcarpetas)',
      sd_move_create_q:           '¿Quieres crear la carpeta «{n}» dentro de la carpeta «{f}» y mover tu archivo?',
      sd_move_confirm_create:     'Crear y mover',
      sd_del_title:               'Eliminar',
      sd_del_folder_q:            '¿Eliminar la carpeta',
      sd_del_folder_items:        'La carpeta contiene {x} items que también se eliminarán.',
      ctx_soundrop_rename:        'Cambiar nombre',
      sd_ren_title:               'Cambiar nombre',
      sd_ren_ph:                  'Nuevo nombre…',
      sd_ren_save:                'Guardar',
      sd_ren_done:                'nombre actualizado',
      sd_ren_error:               'Error al renombrar',
      // ── Soundrop blocked modal ─────────────────────────────
      sd_blocked_title:   'Canción bloqueada',
      sd_blocked_body:    'Para escucharla, conviértela y descárgala en tu Drive.',
      sd_blocked_convert: 'Convertir y guardar',
      sd_blocked_stop:    'Detener',
      ai_btn_label:       'IA',
      // ── Re-download warning ────────────────────────────────
      sd_redownload_title:   'Ya está en tu Drive',
      sd_redownload_msg:     'Esta canción ya fue descargada. ¿Volver a descargar?',
      sd_redownload_confirm: 'Volver a descargar',
    },
    en: {
      // ── Navigation ─────────────────────────────────────────
      home:      'Home',
      browse:    'Browse',
      search:    'Search',
      library:   'Library',
      history:   'History',
      settings:  'Settings',
      nav_radio: 'Radio',
      // ── Login ──────────────────────────────────────────────
      login_tagline: 'Your Google Drive music,\nanywhere.',
      login_btn: 'Continue with Google',
      // ── Home sections ──────────────────────────────────────
      now_playing: 'NOW PLAYING',
      pinned:    'Pinned',
      recents:          'Recents',
      recents_folders:  'Recent folders',
      recents_songs:    'Recent songs',
      recent_playlists: 'Recent playlists',
      top_played:       'Most played',
      stations:         'Stations',
      // ── Home empty states ──────────────────────────────────
      empty_pinned:          'Pin folders from the ··· menu to see them here.',
      empty_recents_folders: 'Folders you open will appear here.',
      empty_recents_songs:   'Songs you listen to will appear here.',
      empty_top_played:      'Your most played songs will appear here.',
      empty_history:         'Songs you listen to will appear here.',
      empty_stations:        'Add a station to favorites to see it here.',
      home_cta_browse:       'Browse your Drive',
      show_all:              'Show all',
      // ── General labels ─────────────────────────────────────
      folders:   'Folders',
      songs:     'Songs',
      playlists: 'Playlists',
      artists:   'Artists',
      no_results:'No results',
      loading:   'Loading…',
      empty_folder: 'Empty folder',
      format_unsupported: 'Unsupported format',
      // ── Context menu ───────────────────────────────────────
      ctx_play:           'Play',
      ctx_go_to_artist:   'Go to artist',
      ctx_artist_radio:   'Artist radio',
      ctx_go_to_album:    'Go to album',
      ctx_go_to_folder:      'Go to Drive folder',
      ctx_send_to_scan:      'Send to scan',
      ds_send_scan_title:    'Scan in progress',
      ds_send_scan_running:  'in progress',
      ds_send_scan_paused:   'paused',
      ds_send_scan_desc:          'The scan is {state}. Do you want to stop it and send "{name}" to the scanner?',
      ds_send_scan_pending_title: 'Incomplete data',
      ds_send_scan_pending_desc:  'There are {count} folder(s) with incomplete data. Resolve them first or discard them to load "{name}".',
      ds_send_scan_discard_send:  'Discard and send',
      ds_send_stop_and_send:      'Stop and send',
      ctx_add_fav_folder: 'Add to favorites',
      ctx_pin_to_home:    'Add to home',
      ctx_radio_add_fav:    'Add to favorites',
      ctx_radio_remove_fav: 'Remove from favorites',
      ctx_radio_restore:    'Restore',
      ctx_unpin_from_home:'Remove from home',
      ctx_remove_from_pl:    'Remove from playlist',
      ctx_remove_top_played: 'Remove from most played',
      ctx_rename:         'Rename',
      ctx_delete:         'Delete',
      ctx_pl_duplicate:   'Duplicate playlist',
      ctx_pl_copy_to:     'Copy songs to…',
      ctx_remove_history: 'Remove from history',
      ctx_mark_fav:       'Mark as favorite',
      radio_search_placeholder: 'Search station…',
      radio_live:               'LIVE',
      radio_tab_favorites:      'Favorites',
      radio_tab_deleted:        'Deleted',
      radio_tab_recordings:     'Recordings',
      empty_radio_recordings:   'No recordings yet. Record a station from the player.',
      empty_radio_recordings_station: 'This station has no recordings.',
      ctx_radio_view_recordings:'View recordings',
      ctx_radio_rec_delete:     'Delete recording',
      toast_radio_rec_renamed:  'Recording renamed',
      toast_radio_rec_rename_failed: 'Couldn\'t rename the recording',
      radio_rec_filter_label:   'Station',
      toast_radio_rec_deleted:  'Recording moved to Drive trash',
      toast_radio_rec_delete_failed: 'Couldn\'t delete the recording',
      empty_radio_favorites:    'You don\'t have any favorite stations yet.',
      empty_radio_deleted:      'No deleted stations.',
      toast_radio_fav_added:    'Added to favorites',
      toast_radio_fav_removed:  'Removed from favorites',
      toast_radio_removed:      'Station removed',
      toast_radio_pin_added:    'Pinned to home',
      toast_radio_pin_removed:  'Removed from home',
      toast_radio_restored:     'Station restored',
      toast_radio_no_queue:     "Can't add to the queue while a radio station is playing",
      toast_radio_no_speed_eq:  'Speed and EQ aren\'t available with a radio station',
      toast_sd_no_eq:           'EQ isn\'t available with Soundrop songs',
      radio_rec_btn:            'Record',
      radio_rec_title:          'Record station',
      radio_rec_from_now:       'From now',
      radio_rec_from_now_sub:   'Start recording from this moment on',
      radio_rec_from_start:     'From when I tuned in',
      radio_rec_from_start_sub: 'No audio accumulated yet',
      radio_rec_includes:       'Includes what is already buffered:',
      radio_rec_recording:      'Recording',
      radio_rec_stop:           'Stop and save',
      radio_rec_discard:        'Discard',
      radio_rec_note:           'Saved to your Drive › Radio recordings',
      toast_radio_rec_unavailable: 'This station can\'t be recorded (no buffer available)',
      toast_radio_rec_started:  'Recording…',
      toast_radio_rec_saving:   'Saving recording to Drive…',
      toast_radio_rec_saved:    'Recording saved to Drive › Grabaciones de radio',
      toast_radio_rec_failed:   'Couldn\'t upload to Drive — downloaded to the device',
      toast_radio_rec_empty:    'Nothing recorded yet',
      toast_radio_rec_discarded:'Recording discarded',
      // ── Queue actions ──────────────────────────────────────
      play_next: 'Play next',
      play_after:'Play later',
      add_to_pl: 'Add to playlist',
      pin_folder:'Pin folder',
      unpin_folder:'Unpin folder',
      add_fav:   'Add to favorites',
      remove_fav:'Remove from favorites',
      // ── Queue panel ────────────────────────────────────────
      queue_title:      'Queue',
      queue_previous:   'Previous',
      queue_now_playing:'Now playing',
      queue_upcoming:   'Up next',
      queue_empty:      'Empty queue',
      // ── Library ────────────────────────────────────────────
      lib_albums:        'Albums',
      lib_favorites:     'Favorites',
      lib_new_playlist:  'New playlist',
      lib_no_favorites:  'No favorites yet.\nTap ♥ on any song.',
      lib_playlist_empty:'This playlist is empty.\nAdd songs from the context menu.',
      lib_no_artists:    'No artists yet.',
      lib_artist_fav:    'Favorite artist',
      // ── Playlist sort ──────────────────────────────────────
      pl_sort_recent:  'Recent',
      // ── Browse ─────────────────────────────────────────────
      browse_back: 'Back',
      // ── Search ─────────────────────────────────────────────
      search_placeholder: 'Songs, folders…',
      search_here: 'Here',
      // ── Session / auth ─────────────────────────────────────
      login_tagline_1:  'Your Google Drive music,',
      login_tagline_2:  'anywhere.',
      login_reconnecting: 'Reconnecting…',
      login_btn:        'Continue with Google',
      login_offline_btn: 'Continue offline',
      login_disclaimer: 'By continuing, Savart will access the Google Drive files you create or open with the app.',
      session_expiring: 'Session expiring soon.',
      renew:     'Renew',
      logout:    'Log out',
      // ── Stats ──────────────────────────────────────────────
      reproductions: 'plays',
      cached:    'Cached',
      // ── Filters ────────────────────────────────────────────
      filter_all:   'All',
      filter_songs: 'Songs',
      play_results: 'Play results',
      filter_folders: 'Folders',
      // ── Settings sections ──────────────────────────────────
      settings_playback:    'Playback',
      settings_eq:          'Equalizer',
      settings_eq_12band:   '12 bands',
      settings_open_eq:     'Open EQ',
      settings_tempo:       'Tempo',
      settings_sleep_timer: 'Sleep timer',
      settings_library:     'Library',
      settings_root_folder: 'Root folder',
      settings_storage:     'Storage',
      settings_cache:       'Cache',
      settings_cache_limit:    'Cache limit',
      settings_clear_cache:    'Clear cache',
      settings_clear_home:      'Clear home',
      settings_clear_home_desc: 'Clears home usage data. Does not affect your Drive files.',
      settings_clear_selected:  'Clear selected',
      settings_clearing:        'Clearing…',
      settings_clear_hint:      'This may take a few seconds',
      settings_normalizer_desc: 'Clears saved gains for all songs. Each song will be re-analyzed next time it plays.',
      settings_reset_norm_btn:  'Reset normalizer gains',
      settings_resetting_norm:  'Resetting…',
      settings_reset_norm_ok:   (n) => `Gains reset (${n} songs). They will be re-analyzed on next play.`,
      settings_reset_norm_err:  'Error resetting gains',
      settings_db_status:      'DB status',
      settings_db_status_desc: 'Synced files in Drive',
      settings_db_view:        'View',
      db_total:                'Total',
      settings_account:       'Account & cache',
      settings_youtube:       'YouTube',
      settings_youtube_desc:  'Connect your YouTube account to import your playlists.',
      settings_yt_not_connected: 'Not connected',
      settings_yt_connect:    'Connect',
      settings_yt_disconnect: 'Disconnect',
      settings_yt_sync_now:   'Sync now',
      settings_yt_sync_btn:   'Sync',
      settings_yt_logout_keep:'Keep your YouTube playlists?',
      settings_yt_keep:       'Keep',
      settings_yt_delete:     'Delete',
      yt_linked_here:         'Your Savart app is linked to the YouTube account %s',
      yt_linked_elsewhere:    'Your Savart app is linked to YouTube account %s on another device. To keep your YouTube playlists in sync, log in here with the same account.',
      yt_change_account:      'Connect another account',
      yt_change_title:        'Change YouTube account',
      yt_change_msg:          'Your YouTube playlists will be removed. Downloaded files will be kept.\nContinue?',
      yt_change_confirm:      'Change account',
      yt_forced_logout_toast: 'YouTube account was disconnected from another device.',
      settings_appearance:    'Appearance',
      settings_language:      'Language',
      settings_theme:       'App theme',
      settings_accent:      'Accent color',
      settings_aura_bg:     'Background',
      settings_aura_glass:  'Glass',
      theme_blue:           'Savart Blue',
      theme_purple:         'Nebula Purple',
      theme_green:          'Emerald',
      theme_amber:          'Golden Amber',
      theme_crimson:        'Crimson',
      theme_cyan:           'Arctic Cyan',
      settings_text_size:   'Text size',
      settings_bot:              'AI assistant',
      settings_bot_enabled:      'Enable the bot',
      settings_bot_enabled_desc: 'Shows the floating assistant button',
      settings_bot_speak:        'Spoken replies',
      settings_bot_speak_desc:   'The bot answers out loud when you speak to it',
      settings_bot_voice:        'Voice commands',
      settings_bot_voice_desc:   'Turn off to use the bot by typing only',
      settings_bot_lang:         'Bot language',
      settings_bot_lang_desc:    'Voice, recognition and replies. Automatic follows the app language',
      settings_bot_lang_auto:    'Automatic',
      settings_bot_color:        'Color & shape',
      settings_bot_color_desc:   'Pick the bot’s shape and color',
      bot_shape_label:           'Shape',
      bot_color_label:           'Color',
      bot_color_accept:          'Accept',
      settings_bot_automic:      'Mic on bot tap',
      settings_bot_automic_desc: 'Listens as soon as you tap the bot. If off, use the mic button inside the panel',
      ai_placeholder:            'What do you want to hear?',
      ai_listening:              'Listening',
      ai_mic_denied:             "Couldn't use the microphone — type your request",
      ai_no_speech:              "Didn't catch that — speak again or type",
      ai_spoken_error:           'I had a problem with that.',
      ai_mic_waiting:            'Waiting for microphone permission',
      ai_mic_none:               "I couldn't find a microphone — type your request",
      ai_voice_unsupported:      "This browser doesn't offer speech recognition (Brave disables it) — type your request",
      settings_account:     'Account',
      settings_drive_linked:'Google Drive linked',
      // ── Settings library rows ──────────────────────────────
      settings_update_lib:      'Update library',
      settings_update_lib_desc: 'Detects new or removed files in Drive',
      settings_drive_index:     'Search index',
      btn_rebuild:              'Rebuild',
      idx_none:                 'Not created yet',
      idx_building:             'Building index… {n} items',
      idx_ready:                '{n} items',
      idx_error:                'Could not finish; it will retry',
      idx_just_now:             'updated just now',
      idx_min_ago:              'updated {n} min ago',
      idx_hr_ago:               'updated {n} h ago',
      idx_day_ago:              'updated {n} d ago',
      idx_toast_ready:          'Search index ready — {n} items',
      settings_scan_folder:     'Scan folder',
      settings_scan_folder_desc:'Pick a specific Drive folder to scan',
      settings_deep_scan:       'Scan & edit',
      settings_deep_scan_desc:  'Detects songs without metadata and lets you edit them',
      // ── EQ ────────────────────────────────────────────────
      eq_preamp:         'Pre-amp',
      eq_balance:        'Balance',
      eq_balance_center: 'Center',
      eq_reset_btn:    'Reset',
      eq_my_presets:      'My presets',
      eq_save_current:    'Save current',
      eq_group_bars:      'Group bars',
      eq_custom_presets:  'Custom presets',
      speed_pin_label:    'Save for this song',
      speed_reset:        'Reset',
      sort_album:         'Album',
      sort_artist:        'Artist',
      eq_preset_flat:  'Flat',
      eq_preset_classical: 'Classical',
      normalizer:      'Normalizer',
      live_gain:       'Live Gain',
      eq_precision:    'Precision',
      eq_prec_done:    'Done',
      // ── Player badges ─────────────────────────────────────
      badge_speed:     'speed',
      badge_norm:      'gain',
      // ── Misc buttons ──────────────────────────────────────
      btn_update:  'Update',
      btn_pick:    'Pick',
      btn_open:    'Open',
      btn_open_tab: 'Open in tab',
      ds_tab_scan: 'Scan',
      // ── Player actions ─────────────────────────────────────
      player_queue:       'Queue',
      player_speed:       'Speed',
      player_timer:       'Timer',
      player_lyrics:      'LYRIC',
      player_video_show:  'Show video',
      player_video_hide:  'Show thumbnail',
      player_video_fill:  'Full width',
      player_video_orig:  'Original size',
      player_show_album:  'SHOW ALBUM',
      lyrics_loading:     'Fetching lyrics…',
      lyrics_not_found:   'Lyrics not found',
      // ── Playlist picker ────────────────────────────────────
      pl_picker_search: 'Search a playlist',
      pl_picker_name:   'Playlist name',
      // ── Toast messages ─────────────────────────────────────
      toast_session_expired:    'Session expired — renew your session',
      toast_folder_error:       'Error loading folder',
      toast_folder_unavailable: 'Folder not available',
      toast_folder_open_error:  'Could not open folder',
      toast_offline_on:         'Offline mode enabled',
      toast_offline_off:        'Offline mode disabled',
      toast_folder_offline:     'Folder unavailable offline',
      offline_stale_cache:      'Cached content — may be outdated',
      toast_added_fav:          'Added to favorites ♥',
      toast_removed_fav:        'Removed from favorites',
      toast_removed_history:       'Removed from history',
      toast_removed_top_played:    'Removed from most played',
      toast_no_playable:        'No playable songs',
      toast_playlist_empty:     'Empty playlist',
      toast_playlist_error:     'Error opening playlist',
      toast_playlist_play_error:'Error playing playlist',
      toast_queue_error:        'Error loading folder',
      toast_pl_add_error:       'Error adding to playlist',
      toast_pl_create_error:    'Error creating playlist',
      toast_pl_remove_error:    'Error removing',
      toast_pl_load_error:      'Error loading playlists',
      toast_removed_pl:         'Song removed from playlist',
      toast_no_folder:          'Folder not available',
      toast_folder_no_songs:    'No playable songs in this folder',
      toast_queue_synced:       'Queue picked up from your other device',
      toast_added_to_pl:        'Added to',
      toast_pl_created:         'Playlist created and song added',
      toast_cache_cleared:      'Cache cleared',
      toast_sleep_stopped:      'Sleep timer: playback stopped',
      toast_back_error:         'Could not navigate to parent folder',
      // ── Native dialog prompts ──────────────────────────────
      prompt_rename_playlist:   'New name:',
      confirm_delete_playlist:  'Delete',
      confirm_logout:           'Log out?',
      prompt_sleep_mins:        'Minutes:',
      prompt_eq_preset_name:    'Preset name:',
      eq_save_preset_title:     'Save EQ preset',
      prompt_eq_preset_default: 'My preset',
      prompt_playlist_name:     'Playlist name:',
      prompt_playlist_default:  'New playlist',
      // ── Button states ──────────────────────────────────────
      save_btn:             'Save',
      saving:               'Saving…',
      saved_ok:             '✓ Saved',
      cancel_btn:           'Cancel',
      confirm_btn:          'Confirm',
      // ── Inline counts (lowercase) ──────────────────────────
      lbl_song:             'song',
      lbl_songs:            'songs',
      lbl_item:             'item',
      lbl_items:            'items',
      lbl_folder_s:         'folder',
      lbl_folders_s:        'folders',
      lbl_songs_updated:    'songs updated',
      // ── Edit controls ──────────────────────────────────────
      edit_tracks_btn:      '✎ Edit songs',
      edit_tracks_done:     '✓ Done',
      // ── Search states ──────────────────────────────────────
      searching:            'Searching…',
      search_error:         'Search error. Please try again.',
      sw_update_ready:      'New version available — tap to update',
      // ── Deep scan controls ─────────────────────────────────
      scan_btn_start:       'Start scan',
      scan_btn_pause:       'Pause',
      scan_btn_resume:      'Resume',
      scan_btn_stop:        'Stop',
      scan_btn_stopping:    'Stopping…',
      ds_reset_btn:              'Reset',
      ds_reset_confirm_title:    'Reset to originals',
      ds_reset_confirm_body:     'Reset all metadata for the scanned folders? Cover art, manual edits, and all saved data will be erased. This cannot be undone.',
      ds_reset_confirm_ok:       'Reset',
      ds_resetting:              'Resetting…',
      ds_apply_cover_btn:   'Apply to songs',
      ds_applying_cover:    'Applying…',
      ds_applied_cover:     '✓ Applied',
      ctx_ds_remove_from_list: 'Remove from list',
      ctx_ds_reset_row:        'Reset to originals',
      scan_status_ready:    'Ready',
      scan_status_paused:   'Paused',
      scan_status_done:     'Done',
      scan_status_scanning: 'Scanning…',
      scan_status_stopped:  'Stopped',
      scan_status_crashed:  'Interrupted',
      scan_log_empty:       'Start a scan to see the log here…',
      scan_no_subfolders:   'No subfolders',
      scan_no_folders:      'No folders to show yet.',
      nav_scan:             'Scan & edit',
      ds_open_folder_btn:   'Open folder',
      ds_change_folder_btn: 'Change folder',
      ds_no_songs:          'No songs found for this album',
      lbl_col_name:         'Name',
      lbl_tipo:             'Type',
      scan_none_complete:   'No fully tagged folders yet.',
      scan_none_skipped:    'No folders skipped yet.',
      scan_lbl_scanned:     'Scanned',
      scan_lbl_complete:    'Complete',
      scan_lbl_missing:     'Missing data',
      scan_lbl_remaining:   'Remaining',
      scan_lbl_estimated:   'Estimated',
      // ── Deep scan — artists ────────────────────────────────
      ds_loading_artists:   'Loading artists…',
      ds_no_artists:        'No artists in library yet.',
      ds_error_artists:     'Error loading artists.',
      ds_all_have_photo:    'All artists have a photo.',
      ds_add_artist_url:    'Add photo URL',
      ds_edit_artist_url:   'Edit photo URL',
      ds_artist_url_title:  'Artist photo URL',
      ds_artists_search:    'Search artist…',
      // ── Repeat mode ────────────────────────────────────────
      repeat_off:           'No repeat',
      repeat_all:           'Repeat all',
      repeat_one:           'Repeat this song',
      // ── Pinning ────────────────────────────────────────────
      item_type_folder:     'Folder',
      item_type_song:       'Song',
      toast_pinned:         'pinned to Home',
      toast_unpinned:       'removed from Home',
      // ── Toasts ─────────────────────────────────────────────
      toast_rescan_start:   'Rescanning album…',
      toast_rescan_folder:  'Rescanning folder…',
      toast_rescan_done:    'Rescan complete',
      toast_rescan_none:    'No visible albums to rescan',
      toast_audio_error:    'Playback error',
      toast_download_error: 'Error downloading track',
      toast_sd_saved:       '✓ Saved to Drive · Soundrop',
      toast_sd_save_error:  'Error saving to Drive',
      toast_clear_error:    'Error clearing',
      toast_lib_error:      'Error updating library',
      toast_type_error:     'Error changing type',
      toast_shuffle_on:     'Shuffle on',
      toast_shuffle_off:    'Shuffle off',
      toast_photo_saved:    'Photo saved',
      toast_photo_deleted:  'Photo deleted',
      toast_save_error:     'Error saving',
      toast_preset_loaded:  'loaded',
      toast_preset_updated: 'updated',
      toast_preset_deleted: 'deleted',
      eq_del_title:         'Delete preset',
      eq_del_msg:           'Delete the preset',
      eq_del_confirm:       'Delete',
      pl_del_title:         'Delete playlist',
      pl_del_msg:           'Delete the playlist',
      pl_del_confirm:       'Delete',
      rescan_confirm_msg:   'albums will be rescanned. This may take several minutes. Continue?',
      // ── Deep scan HTML labels ──────────────────────────────
      ds_folder_label:      'Folder:',
      ds_change_btn:        'Change',
      ds_all_btn:           'All',
      ds_with_photo:        'with photo',
      ds_without_photo:     'without photo',
      ds_total_lbl:         'total',
      ds_only_no_photo:     'Without photo only',
      ds_open_artists:      'Open this panel to load artists…',
      ds_select_folder:     'Select folder',
      ds_select_btn:        'Select this folder',
      ds_scan_skipped:      'Skipped',
      // ── Sleep timer ────────────────────────────────────────
      sleep_timer_title:    'Sleep Timer',
      sleep_custom:         'Custom',
      sleep_off:            'Off',
      sleep_mins_unit:      'minutes',
      // ── Boot loading ───────────────────────────────────────
      boot_loading:         'Loading data from cloud…',
      // ── Rescan modals ──────────────────────────────────────
      ds_rescan_title:      'Rescan albums',
      ds_rescan_skip_lbl:   'Skip already scanned',
      ds_rescan_skip_desc:  'Only processes new or unvisited folders',
      ds_rescan_all_lbl:    'Rescan everything',
      ds_rescan_all_desc:   'Includes previously scanned folders',
      ds_already_scanned:      'Folder already scanned',
      ds_rescan_prompt:        'This folder contains previously scanned subfolders. What do you want to do?',
      ds_rescan_folder_prompt: 'The folder "{name}" was previously scanned. What do you want to do?',
      ds_err_scan_folder:      'Error scanning folder',
      rescan_btn:           'Rescan',
      rescan_stop_btn:      'Stop',
      rescan_stopping_btn:  'Stopping…',
      toast_rescan_stopped: 'Rescan stopped',
      rescan_manual_warn:   'have manually edited data that will be replaced on rescan.',
      rescan_manual_warn_single: 'has manually edited data that will be replaced on rescan.',
      // ── Collections / Albums ───────────────────────────────
      ctx_go_to_collection:    'Go to collection',
      lbl_rescanned:           'Rescanned',
      lbl_manual_edit:         'Manual edit',
      ctx_move_to_albums:      'Move to Albums',
      ctx_move_to_collections: 'Move to Collections',
      ctx_edit_song:           'Edit song',
      ctx_edit_album:          'Edit album',
      ctx_edit_collection:     'Edit collection',
      btn_reset_id3:           'Reset ID3',
      btn_resetting:           'Resetting…',
      toast_reset_id3_done:    'songs reset to ID3',
      lbl_collection:          'Collection',
      lbl_album_chip:          'Album',
      ds_convert_to_col:       'Convert to Collection',
      ds_convert_to_album:     'Convert to Album',
      lbl_name:                'Name',
      lbl_title:               'Title',
      lbl_artist:              'Artist',
      lbl_album:               'Album',
      lbl_year:                'Year',
      lbl_year_ph:             '2024',
      lbl_cover_url:           'Cover URL',
      lbl_apply_to_all:        'Apply to all',
      lbl_embedded_cover:      '(Embedded Cover)',
      toast_moved_to_albums:      'Moved to Albums',
      toast_moved_to_collections: 'Moved to Collections',
      toast_cleared:              'Cleared ✓',
      toast_download_start:       'Downloading…',
      toast_download_done:        'Downloaded ✓',
      toast_download_error:       'Error downloading',
      ctx_sd_download:            'Save to Drive',
      ctx_download:                'Download',
      ctx_download_zip:            'Download ZIP',
      zip_preparing:               'Preparing ZIP…',
      zip_progress:                'ZIP · {n}/{total} songs',
      zip_building:                'Building the ZIP…',
      zip_cancel:                  'Cancel',
      zip_cancelling:              'Cancelling…',
      zip_cancelled:               'ZIP download cancelled',
      zip_done:                    'ZIP ready · {n} songs ✓',
      zip_done_partial:            'ZIP ready · {n} songs ({f} failed)',
      zip_error:                   'Error creating the ZIP',
      zip_busy:                    'A ZIP is already in progress',
      zip_too_big:                 'This folder is too big for a ZIP (max 200 MB)',
      zip_limit_title:             'Folder too big for a ZIP',
      zip_limit_body:              'This folder has {n} songs and weighs {size}. A ZIP can hold up to {max}.',
      zip_limit_heaviest:          'Heaviest songs:',
      zip_limit_partial:           'You can download {k} of the {n} songs ({size}).',
      zip_limit_none:              'No song fits within the limit.',
      zip_limit_accept:            'Download {k}',
      ctx_soundrop_delete:        'Delete',
      ctx_soundrop_delete_confirm:'Delete',
      ctx_soundrop_deleted:       'Deleted from Soundrop',
      ctx_soundrop_delete_error:  'Error deleting item',
      ctx_soundrop_move:          'Move to…',
      sd_move_title:              'Move to',
      sd_move_new_ph:             'New folder…',
      sd_move_create:             'Create',
      sd_move_loading:            'Loading folders…',
      sd_move_done:               'Moved to',
      sd_move_error:              'Move failed',
      sd_move_btn:                'Move',
      sd_move_same:               'Already in that folder',
      sd_move_empty:              '(no subfolders)',
      sd_move_create_q:           'Create folder “{n}” inside “{f}” and move your file?',
      sd_move_confirm_create:     'Create & move',
      sd_del_title:               'Delete',
      sd_del_folder_q:            'Delete the folder',
      sd_del_folder_items:        'The folder contains {x} items that will also be deleted.',
      ctx_soundrop_rename:        'Rename',
      sd_ren_title:               'Rename folder',
      sd_ren_ph:                  'New name…',
      sd_ren_save:                'Save',
      sd_ren_done:                'name updated',
      sd_ren_error:               'Rename failed',
      // ── Soundrop blocked modal ─────────────────────────────
      sd_blocked_title:   'Blocked song',
      sd_blocked_body:    'To play it, convert it and save it to your Drive.',
      sd_blocked_convert: 'Convert and save',
      sd_blocked_stop:    'Stop',
      ai_btn_label:       'AI',
      // ── Re-download warning ────────────────────────────────
      sd_redownload_title:   'Already in your Drive',
      sd_redownload_msg:     'This song was already downloaded. Download again?',
      sd_redownload_confirm: 'Download again',
    },
  };

  function t(key) {
    return STRINGS[_currentLang]?.[key] ?? STRINGS['es'][key] ?? key;
  }

  /* ── View routing ────────────────────────────────────────── */

  /**
   * Navigate to a top-level view.
   * Hides all .screen elements, shows the target one.
   * Updates nav tab / sidebar active state.
   * @param {string} viewId - 'home' | 'browse' | 'search' | 'library' | 'settings' | 'eq' | 'login'
   */
  function showView(viewId) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('.nav-tab, #sidebar .nav-item').forEach(el => {
      el.classList.remove('active');
      if (el.dataset.view === viewId) el.classList.add('active');
    });

    const screen = document.getElementById(`screen-${viewId}`);
    if (screen) screen.classList.add('active');

    _currentView = viewId;

    // Show/hide structural elements
    const isLoggedIn = viewId !== 'login';
    document.getElementById('bottom-nav').style.display = isLoggedIn ? '' : 'none';
    document.getElementById('sidebar').style.display    = isLoggedIn ? '' : 'none';
    // El personaje del bot IA solo aparece cuando ya se muestra el Home (no en el login)
    document.body.classList.toggle('on-login', !isLoggedIn);
  }

  function getCurrentView() { return _currentView; }

  /* ── Toast ──────────────────────────────────────────────── */

  /**
   * Show a brief toast message.
   * @param {string} message
   * @param {'default'|'error'|'success'} type
   */
  function showToast(message, type = 'default') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'toast';
    if (type === 'error')   toast.style.borderColor = 'var(--error)';
    if (type === 'success') toast.style.borderColor = 'var(--success)';
    toast.textContent = message;

    container.appendChild(toast);
    setTimeout(() => toast.remove(), 2800);
  }

  /* ── Token renewal banner ────────────────────────────────── */

  function showTokenBanner() {
    const banner = document.getElementById('token-banner');
    if (banner) banner.classList.add('visible');
  }

  function hideTokenBanner() {
    const banner = document.getElementById('token-banner');
    if (banner) banner.classList.remove('visible');
  }

  /* ── Player cover fallback for radio stations without a logo ──────────
     v3.5.660: when the currently playing track is a radio station with no
     displayable cover (no logo/thumbnailUrl, or the image fails to load),
     fill the ENTIRE cover rectangle with a deterministic per-station color
     (same _stationColor() hash the Radio screen's own rows already use) and
     swap the generic music-note placeholder icon for the radio icon. Unlike
     the small icon-sized badge used in the Radio list rows, here the color
     covers the whole player-cover box — set unconditionally for radio tracks
     (harmless when a real cover image is showing on top of it, and means an
     image that fails to load later already has the right color behind it,
     no extra onerror wiring needed). */

  /** Pull the `d` attribute out of a `iconXxx()`-generated single-path SVG string. */
  function _pathDataOf(svgMarkup) {
    const m = /\sd="([^"]+)"/.exec(svgMarkup || '');
    return m ? m[1] : '';
  }

  /**
   * @param {HTMLElement|null} containerEl - the thumb/art box (gets the inline background)
   * @param {HTMLElement|null} iconHostEl  - either the wrapping placeholder <div>
   *   (mini-player, expanded player) or the bare <svg> itself (desk micro-player);
   *   in both cases only the inner <path d> is touched, so ids/sizing/viewBox
   *   stay exactly as authored in index.html.
   * @param {DriveItem|null} track
   */
  function _applyPlayerThumbRadioFallback(containerEl, iconHostEl, track) {
    if (!containerEl) return;
    const isRadio = !!track?.isRadio;
    containerEl.style.background = isRadio
      ? _stationColor(track.stationName || track.displayName || track.name || '')
      : '';
    if (!iconHostEl) return;
    const pathEl = iconHostEl.tagName === 'svg'
      ? iconHostEl.querySelector('path')
      : iconHostEl.querySelector('svg path');
    if (pathEl) {
      pathEl.setAttribute('d', _pathDataOf(isRadio ? iconRadio() : iconMusicNote()));
    }
  }

  /* ── Mini-player ─────────────────────────────────────────── */

  /**
   * Update the mini-player with current track info.
   * @param {DriveItem|null} track
   * @param {boolean} isPlaying
   */
  function updateMiniPlayer(track, isPlaying) {
    const mp = document.getElementById('mini-player');
    if (!mp) return;

    if (!track) {
      mp.classList.remove('visible', 'playing');
      _updateDeskMicroPlayer(null);
      return;
    }

    mp.classList.add('visible');
    mp.classList.toggle('playing', isPlaying);

    const titleEl  = mp.querySelector('.mini-title');
    const artistEl = mp.querySelector('.mini-artist');
    const thumbImg = mp.querySelector('.mini-thumb img');

    _applyMarquee(titleEl, track.displayName || track.name || '');
    if (artistEl) artistEl.textContent = track.artist || '';

    if (thumbImg) {
      thumbImg.onerror = null;
      if (track.thumbnailUrl) {
        thumbImg.onerror = () => { thumbImg.style.display = 'none'; };
        thumbImg.src = track.thumbnailUrl;
        thumbImg.style.display = '';
      } else {
        thumbImg.style.display = 'none';
      }
    }
    _applyPlayerThumbRadioFallback(
      mp.querySelector('.mini-thumb'),
      mp.querySelector('.mini-thumb .thumb-placeholder'),
      track
    );

    // Update play/pause icon (mobile + desktop)
    const btnPlay = mp.querySelector('.btn-play-mini');
    if (btnPlay) btnPlay.innerHTML = isPlaying ? iconPause() : iconPlay();
    const btnPlayDesk = mp.querySelector('.btn-play-mini-desk');
    if (btnPlayDesk) btnPlayDesk.innerHTML = isPlaying ? iconPause(18) : iconPlay(18);

    // Show/hide SD download button (mobile mini-player)
    const btnSdMini = document.getElementById('btn-mini-sd-download');
    if (btnSdMini) btnSdMini.style.display = track?.isSoundrop ? '' : 'none';

    // Show/hide SD chip on mini-player cover art
    const miniSdChip = document.getElementById('mini-sd-chip');
    if (miniSdChip) _applyPlayerSdChip(miniSdChip, track);

    // Sync desk micro player
    _updateDeskMicroPlayer(track, isPlaying);
  }

  /** Populate #desk-micro-player fields with current track info and play state. */
  function _updateDeskMicroPlayer(track, isPlaying) {
    const titleEl  = document.getElementById('dmp-title');
    const artistEl = document.getElementById('dmp-artist');
    const img      = document.getElementById('dmp-thumb-img');
    const icon     = document.getElementById('dmp-thumb-icon');
    if (!titleEl) return;

    titleEl.textContent  = track ? (track.displayName || track.name || '—') : '—';
    if (artistEl) artistEl.textContent = track?.artist || '';

    if (img && icon) {
      img.onerror = null;
      if (track?.thumbnailUrl) {
        img.onerror        = () => { img.style.display = 'none'; icon.style.display = ''; };
        img.src            = track.thumbnailUrl;
        img.style.display  = '';
        icon.style.display = 'none';
      } else {
        img.src            = '';
        img.style.display  = 'none';
        icon.style.display = '';
      }
    }
    _applyPlayerThumbRadioFallback(img?.closest('.dmp-thumb'), icon, track);

    // Update play/pause icon
    const playBtn = document.getElementById('dmp-btn-play');
    if (playBtn) playBtn.innerHTML = isPlaying ? iconPause(18) : iconPlay(18);

    // Show/hide SD chip on desk micro-player cover
    const dmpSdChip = document.getElementById('dmp-sd-chip');
    if (dmpSdChip) _applyPlayerSdChip(dmpSdChip, track);
  }

  /* ── Expanded player ────────────────────────────────────── */

  /**
   * Open or close the expanded player.
   * @param {boolean} open
   */
  function _isDesktop() {
    return window.matchMedia('(min-width: 768px)').matches;
  }

  function setExpandedPlayerVisible(open) {
    if (_isDesktop()) return; // Always visible as right panel on desktop
    const ep = document.getElementById('player-expanded');
    if (!ep) return;

    if (open) {
      // 1. Make element renderable (display: flex) while still off-screen (translateY(100%))
      ep.style.display = 'flex';
      // 2. Force a reflow so the browser registers the starting transform before we add .visible
      //    Without this, going from display:none skips the transition entirely.
      ep.offsetHeight; // eslint-disable-line no-unused-expressions
      // 3. Add .visible → CSS transition fires: translateY(100%) → translateY(0)
      ep.classList.add('visible');
    } else {
      // 1. Remove .visible → CSS transition fires: translateY(0) → translateY(100%)
      ep.classList.remove('visible');
      // 2. After the slide-down completes, hide from layout so it can't be tabbed to
      const onEnd = () => {
        if (!ep.classList.contains('visible')) {
          ep.style.display = 'none';
        }
      };
      ep.addEventListener('transitionend', onEnd, { once: true });
    }
  }

  function isExpandedPlayerVisible() {
    if (_isDesktop()) return true; // Always visible on desktop
    return document.getElementById('player-expanded')?.classList.contains('visible') ?? false;
  }

  /**
   * Update the expanded player with current track info.
   * @param {DriveItem|null} track
   * @param {boolean} isPlaying
   */
  function updateExpandedPlayer(track, isPlaying) {
    const ep = document.getElementById('player-expanded');
    if (!ep) return;

    // Title
    const titleEl  = document.getElementById('pexp-title');
    const artistEl = document.getElementById('pexp-artist');
    const albumEl  = document.getElementById('pexp-album');
    const fileEl   = document.getElementById('pexp-file');

    _applyMarquee(titleEl, track ? (track.displayName || track.name || '') : '—');
    if (artistEl) artistEl.textContent = track?.artist || '';
    if (albumEl)  albumEl.textContent  = track?.isRadio ? t('radio_live') : (track?.albumName ? `${track.albumName}${track.year ? ' · ' + track.year : ''}` : '');

    // File info: "04 Comfortably Numb.flac · 38.2 MB" (skipped for live radio — no file)
    if (fileEl && track && !track.isRadio) {
      const ext  = (track.name || '').split('.').pop();
      const size = track.size ? formatBytes(parseInt(track.size, 10)) : '';
      fileEl.textContent = [track.name, size].filter(Boolean).join(' · ');
    } else if (fileEl) {
      fileEl.textContent = '';
    }

    // File badges: type · kbps · size
    const badgesEl   = document.getElementById('pexp-badges');
    const badgeType  = document.getElementById('pexp-badge-type');
    const badgeKbps  = document.getElementById('pexp-badge-kbps');
    const badgeSize  = document.getElementById('pexp-badge-size');
    const badgeRadioBuffer = document.getElementById('pexp-badge-radio-buffer');
    if (badgesEl && track && !track.isSoundrop && !track.isRadio) {
      const ext     = (track.name || '').split('.').pop().toUpperCase() || '—';
      const sizeNum = parseInt(track.size || '0', 10);
      const durMs   = parseInt(track.durationMs || '0', 10);
      const sizeStr = sizeNum > 0 ? formatBytes(sizeNum) : '—';

      // Prefer real bitrate from headers; fall back to size/duration estimate
      let kbps = track.bitrate || null;
      if (!kbps && sizeNum > 0 && durMs > 0) {
        kbps = Math.round((sizeNum * 8) / durMs);
      }

      if (badgeType) { badgeType.textContent = ext;                              badgeType.style.display = ''; }
      if (badgeKbps) { badgeKbps.textContent = kbps ? `${kbps} kbps` : '— kbps'; badgeKbps.style.display = ''; }
      if (badgeSize) { badgeSize.textContent = sizeStr;                           badgeSize.style.display = ''; }
      if (badgeRadioBuffer) badgeRadioBuffer.style.display = 'none';
      const _ytq = document.getElementById('pexp-badge-ytq'); if (_ytq) _ytq.style.display = 'none';
      badgesEl.style.visibility = 'visible';
    } else if (badgesEl) {
      // v3.5.732: el chip de calidad de video lo enciende app.js (_ytQualityTick) solo en Soundrop
      if (!(track?.isSoundrop && String(track?.id || '').startsWith('sd_'))) {
        const _ytq = document.getElementById('pexp-badge-ytq'); if (_ytq) _ytq.style.display = 'none';
      }
      // SD track: hide Drive-only chips but keep badges row visible so the
      // speed chip (which applies to SD too) remains visible.
      if (badgeType) badgeType.style.display = 'none';
      if (badgeKbps) badgeKbps.style.display = 'none';
      if (badgeSize) badgeSize.style.display = 'none';
      // v3.5.662: radio's own buffer-size chip — shown only for radio (not
      // plain Soundrop tracks, which also land in this branch). Text content
      // is kept current by updateRadioSeekButtons(), called periodically
      // while a radio station plays (see app.js _onProgress/_onTrackChange).
      if (badgeRadioBuffer) badgeRadioBuffer.style.display = track?.isRadio ? '' : 'none';
      badgesEl.style.visibility = 'visible';
    }

    // Album art
    const artImg  = document.getElementById('pexp-art-img');
    const artPh   = document.getElementById('pexp-art-placeholder');
    if (artImg && artPh) {
      artImg.onerror = null;
      if (track?.thumbnailUrl) {
        artImg.onerror       = () => { artImg.style.display = 'none'; artPh.style.display = ''; };
        artImg.src           = track.thumbnailUrl;
        artImg.style.display = '';
        artPh.style.display  = 'none';
      } else {
        artImg.style.display = 'none';
        artPh.style.display  = '';
      }
    }
    _applyPlayerThumbRadioFallback(document.getElementById('pexp-art'), artPh, track);

    // Play/Pause button icon
    const playBtn = document.getElementById('btn-pexp-play');
    if (playBtn) {
      playBtn.innerHTML = isPlaying ? iconPause(30) : iconPlay(30);
    }

    // SD chip on album art
    const artWrap = document.getElementById('pexp-art');
    if (artWrap) {
      let sdChip = artWrap.querySelector('.sd-thumb-chip--exp');
      const _showExp = track?.isSoundrop || track?.soundropSaved;
      if (_showExp) {
        if (!sdChip) {
          sdChip = document.createElement('span');
          // v3.5.729: dentro del grupo de controles (a la derecha del botón imagen/video)
          (artWrap.querySelector('.pexp-video-ctrls') || artWrap).appendChild(sdChip);
        }
        sdChip.className = 'sd-thumb-chip sd-thumb-chip--exp';
        const _isCheck = (track?.isSoundrop && track?.sdCached) || track?.soundropSaved;
        if (_isCheck) {
          sdChip.classList.add('sd-thumb-chip--saved');
          sdChip.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
        } else {
          sdChip.textContent = 'SD';
        }
        sdChip.style.display = '';
      } else if (sdChip) {
        sdChip.style.display = 'none';
      }
    }

    // Show/hide SD download button (expanded player header)
    const btnSdExp = document.getElementById('btn-pexp-sd-download');
    if (btnSdExp) btnSdExp.style.display = track?.isSoundrop ? '' : 'none';
    // v3.5.720: botón Video/Miniatura — solo pistas YouTube (Soundrop sin guardar en Drive)
    const btnVid = document.getElementById('btn-pexp-video');
    if (btnVid) btnVid.style.display = (track?.isSoundrop && String(track.id || '').startsWith('sd_')) ? '' : 'none';
  }

  /**
   * Update the expanded player progress bar.
   * @param {number} currentTime - seconds
   * @param {number} duration    - seconds
   */
  function updateExpandedPlayerProgress(currentTime, duration) {
    if (_seekDragging) return; // v3.5.525: el usuario arrastra — no pisar el preview
    const fill    = document.getElementById('pexp-progress-fill');
    const curEl   = document.getElementById('pexp-time-cur');
    const totEl   = document.getElementById('pexp-time-tot');

    // Live radio stream: duration is Infinity.
    if (duration === Infinity) {
      // v3.5.664: when the DVR rolling buffer is active, show position
      // WITHIN the retained window (like a live-TV "behind live" scrubber)
      // instead of a flat, non-interactive full bar — this is what lets the
      // main progress bar rewind/forward too, not just the 15s/30s buttons
      // (see the pexp-progress-track drag handler in app.js, which does the
      // actual seeking via Player.radioSeekTo()).
      const dvr = (typeof Player !== 'undefined') ? Player.getRadioDvrState() : null;
      if (dvr && dvr.available && dvr.rangeEnd > dvr.rangeStart) {
        const pct = (dvr.currentTime - dvr.rangeStart) / (dvr.rangeEnd - dvr.rangeStart);
        if (fill)  fill.style.width = `${Math.min(100, Math.max(0, pct * 100))}%`;
        // v3.5.669: izquierda = tiempo avanzado dentro del buffer (positivo),
        // derecha = lo que va sumando el buffer (largo retenido, crece hasta ~5 min).
        if (curEl) curEl.textContent = formatTime(Math.max(0, dvr.currentTime - dvr.rangeStart));
        if (totEl) totEl.textContent = formatTime(dvr.rangeEnd - dvr.rangeStart);
        return;
      }
      // No DVR buffer for this station (CORS-blocked, or still connecting) —
      // bar isn't interactive, exactly as before this version.
      if (fill)  fill.style.width = '100%';
      if (curEl) curEl.textContent = t('radio_live');
      if (totEl) totEl.textContent = '';
      return;
    }

    if (fill && duration > 0) {
      fill.style.width = `${(currentTime / duration) * 100}%`;
    }
    if (curEl) curEl.textContent = formatTime(currentTime);
    if (totEl) totEl.textContent = formatTime(duration);
  }

  /* ── Seek con drag (v3.5.525) ────────────────────────────── */
  let _seekDragging = false;

  /** Activa/desactiva el modo drag del seek — mientras está activo, los ticks
   *  del player no pisan la barra y el fill se mueve sin transición. */
  function setSeekDragging(v) {
    _seekDragging = !!v;
    const fill = document.getElementById('pexp-progress-fill');
    if (fill) fill.style.transition = _seekDragging ? 'none' : '';
  }

  /** Pinta la posición del drag (0..1) + tiempo previsualizado. */
  function previewSeek(pct, duration) {
    const fill = document.getElementById('pexp-progress-fill');
    if (fill) fill.style.width = `${pct * 100}%`;
    const curEl = document.getElementById('pexp-time-cur');
    if (curEl && duration > 0) curEl.textContent = formatTime(pct * duration);
  }

  /**
   * v3.5.664: radio counterpart to previewSeek() — maps the 0..1 drag
   * fraction onto the DVR buffer's retained range (snapshotted by the caller
   * at pointerdown, see app.js) instead of a normal song duration, and shows
   * "-M:SS" behind live rather than an elapsed time.
   * @param {number} pct - 0..1 position along the track
   * @param {{start:number,end:number}} range - buffered range snapshot
   */
  function previewRadioSeek(pct, range) {
    const fill = document.getElementById('pexp-progress-fill');
    if (fill) fill.style.width = `${pct * 100}%`;
    const curEl = document.getElementById('pexp-time-cur');
    if (curEl && range && range.end > range.start) {
      const target = range.start + pct * (range.end - range.start);
      curEl.textContent = formatTime(target - range.start); // v3.5.669: tiempo positivo dentro del buffer
    }
  }

  /**
   * Update the mini-player progress bar.
   * @param {number} currentTime - seconds
   * @param {number} duration    - seconds
   */
  function updateProgress(currentTime, duration) {
    const mp = document.getElementById('mini-player');
    if (!mp) return;

    const bar = mp.querySelector('.mini-progress');
    if (!bar) return;
    if (duration === Infinity) { bar.style.width = '100%'; return; } // live radio stream
    if (duration > 0) bar.style.width = `${(currentTime / duration) * 100}%`;
  }

  /**
   * Radio Emisoras: enable/disable the 15s/30s rewind/forward buttons across
   * all 4 player surfaces (pexp, mobile mini-player, desktop mini-player,
   * desktop micro-player) based on Player.getRadioDvrState(). Buttons are
   * matched by their data-seek attribute (-30/-15/15/30), not by id, since
   * each surface has its own copy of all four (see .radio-seek-btn).
   * @param {{available:boolean, canBack15:boolean, canBack30:boolean, canFwd15:boolean, canFwd30:boolean}} state
   */
  function updateRadioSeekButtons(state) {
    const s = state || {};
    document.querySelectorAll('.radio-seek-btn').forEach(btn => {
      const delta = parseInt(btn.dataset.seek, 10);
      let enabled = false;
      if (delta === -30) enabled = !!s.canBack30;
      else if (delta === -15) enabled = !!s.canBack15;
      else if (delta === 15) enabled = !!s.canFwd15;
      else if (delta === 30) enabled = !!s.canFwd30;
      btn.disabled = !enabled;
    });
    // v3.5.662: keep the expanded player's buffer-size chip current too —
    // same DVR state object, just a different field (bufferMB).
    const badgeBuf = document.getElementById('pexp-badge-radio-buffer');
    if (badgeBuf) {
      badgeBuf.textContent = s.available ? `${(s.bufferMB || 0).toFixed(1)} MB` : '0.0 MB';
    }
    // v3.5.670: botón Grabar — estado (grabando / sin buffer) y contador de tiempo
    const recBtn = document.getElementById('btn-pexp-rec');
    if (recBtn && typeof Player !== 'undefined' && Player.getRadioRecState) {
      const rs = Player.getRadioRecState();
      recBtn.classList.toggle('recording', !!rs.recording);
      recBtn.classList.toggle('rec-unavailable', !rs.available);
      const lbl = document.getElementById('pexp-rec-label');
      if (lbl) lbl.textContent = rs.recording ? formatTime(rs.elapsedMs / 1000) : t('radio_rec_btn');
    }
  }

  /* ── Home screen rendering ────────────────────────────────── */

  /**
   * Render the Home screen with pinned, recents, and top played.
   * @param {{ pinned: Object[], recents: Object[], topPlayed: Object[] }} data
   */
  /* Firmas del último render por sección (fix I2 — render diferencial).
     Solo campos ESTABLES (ids, nombres, contadores): las URLs blob cambian en
     cada render y anularían el skip; los covers se parchean in-place por los
     prefetchers, no requieren rebuild. */
  let _homeSectionSigs = {};

  function _homeSectionSig(items) {
    return (items || []).map(i =>
      `${i.id}|${i.displayName || i.name || ''}|${i.artist || ''}|${i.playCount || 0}|` +
      `${i.songCount || 0}|${(i.resolvedCovers || i.coverUrls || []).length}|${i.folderType || ''}|` +
      `${i.embedBlocked ? 1 : 0}`
    ).join('§');
  }

  /**
   * Invalida las firmas del render diferencial — el PRÓXIMO renderHome hará
   * rebuild completo aunque los datos parezcan iguales. Necesario tras el
   * pintado desde el snapshot de localStorage: ese snapshot no lleva URLs
   * blob (se filtran al guardar), así que las cards de canciones con cover
   * embebido quedan en placeholder; sin invalidar, el render fresco (que sí
   * inyecta los coverBlobs de IDB de forma síncrona) se saltaría por firma
   * idéntica y los covers de Drive no se pintarían al cargar la app.
   */
  function invalidateHomeRender() {
    _homeSectionSigs = {};
  }

  function renderHome({ pinned = [], recents = [], topPlayed = [], playlists = [], stations = [] }) {
    const screen = document.getElementById('screen-home');
    if (!screen) return;

    const content = screen.querySelector('.home-content') || screen;

    // ── Render diferencial (fix I2) ─────────────────────────────────────────
    const recentSongsPre = recents.filter(r => r.type === 'song').slice(0, 12);
    const hasDataPre = pinned.length > 0 || recents.length > 0 || topPlayed.length > 0;
    const sigs = {
      cta:        hasDataPre ? '' : 'CTA',
      pinned:     _homeSectionSig(pinned),
      playlists:  playlists.length > 0 ? _homeSectionSig(playlists) : '',
      recents:    _homeSectionSig(recentSongsPre),
      top_played: _homeSectionSig(topPlayed),
      stations:   _homeSectionSig(stations),
    };
    const domHasSections = !!content.querySelector('.home-section[data-section-type]');

    // Fast path 1: NADA cambió → no tocar el DOM (adiós flicker y re-decode de covers)
    if (domHasSections && JSON.stringify(sigs) === JSON.stringify(_homeSectionSigs)) return;

    // Fast path 2: misma estructura (mismas secciones presentes, sin CTA) →
    // reemplazar SOLO las secciones cuya firma cambió; las demás quedan intactas.
    const samePresence = domHasSections &&
      sigs.cta === '' && (_homeSectionSigs.cta ?? 'x') === '' &&
      ((sigs.playlists !== '') === !!content.querySelector('.home-section[data-section-type="playlists"]')) &&
      ((sigs.stations !== '') === !!content.querySelector('.home-section[data-section-type="stations"]')) &&
      !!content.querySelector('.home-section[data-section-type="pinned"]') &&
      !!content.querySelector('.home-section[data-section-type="recents"]') &&
      !!content.querySelector('.home-section[data-section-type="top_played"]');

    if (samePresence) {
      const builders = {
        pinned:     () => _buildHomeSection(t('pinned'), pinned, 'pinned'),
        playlists:  () => _buildHomeSection(t('recent_playlists'), playlists, 'playlists'),
        stations:   () => _buildHomeSection(t('stations'), stations, 'stations'),
        recents:    () => _buildHomeSection(t('recents_songs'), recentSongsPre, 'recents'),
        top_played: () => _buildHomeSection(t('top_played'), topPlayed, 'top_played'),
      };
      for (const type of ['pinned', 'playlists', 'stations', 'recents', 'top_played']) {
        if (type === 'playlists' && sigs.playlists === '') continue;
        if (type === 'stations' && sigs.stations === '') continue;
        if (sigs[type] === _homeSectionSigs[type]) continue; // sección sin cambios
        const cur = content.querySelector(`.home-section[data-section-type="${type}"]`);
        if (!cur) continue;
        const row = cur.querySelector('.home-cards-scroll');
        const h   = row ? row.scrollLeft : 0;
        const fresh = builders[type]();
        cur.replaceWith(fresh);
        if (h > 0) {
          requestAnimationFrame(() => {
            const newRow = fresh.querySelector('.home-cards-scroll');
            if (newRow) newRow.scrollLeft = h;
          });
        }
      }
      _homeSectionSigs = sigs;
      return;
    }
    _homeSectionSigs = sigs;

    // ── Rebuild completo (primera vez o cambio de estructura) ───────────────
    // Save scroll positions before tearing down DOM so we can restore them after rebuild.
    // Vertical: main screen scroll (user may have scrolled past the first section).
    // Horizontal: each section's card-row scroll (recents, top_played, etc.).
    const savedVertical = content.scrollTop || screen.scrollTop || 0;
    const savedHScroll  = {};
    content.querySelectorAll('.home-section[data-section-type]').forEach(sec => {
      const row = sec.querySelector('.home-cards-scroll');
      if (row && row.scrollLeft > 0) savedHScroll[sec.dataset.sectionType] = row.scrollLeft;
    });

    // Clear dynamic sections + old CTA
    content.querySelectorAll('.home-section, .home-cta-btn').forEach(s => s.remove());

    // Always hide old global empty state
    const emptyState = document.getElementById('home-empty-state');
    if (emptyState) emptyState.style.display = 'none';

    const hasData = pinned.length > 0 || recents.length > 0 || topPlayed.length > 0;

    // Show prominent CTA only when completely empty (first-run)
    if (!hasData) {
      const ctaBtn = document.createElement('button');
      ctaBtn.className = 'home-cta-btn btn-primary';
      ctaBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>
        ${t('home_cta_browse')}
      `;
      ctaBtn.addEventListener('click', () => {
        if (typeof App !== 'undefined') App.onNavClick?.('browse');
      });
      content.appendChild(ctaBtn);
    }

    // Only songs in recents row (folders row removed; replaced by playlists), max 12
    const recentSongs = recents.filter(r => r.type === 'song').slice(0, 12);

    content.appendChild(_buildHomeSection(t('pinned'), pinned, 'pinned'));
    // Playlists row: only rendered if user has playlists
    if (playlists.length > 0) {
      content.appendChild(_buildHomeSection(t('recent_playlists'), playlists, 'playlists'));
    }
    if (stations.length > 0) {
      content.appendChild(_buildHomeSection(t('stations'), stations, 'stations'));
    }
    content.appendChild(_buildHomeSection(t('recents_songs'), recentSongs, 'recents'));
    content.appendChild(_buildHomeSection(t('top_played'), topPlayed, 'top_played'));

    // Restore scroll positions after DOM is rebuilt.
    // requestAnimationFrame defers until the browser has painted the new layout,
    // otherwise scrollLeft/scrollTop assignments may be ignored on zero-height nodes.
    requestAnimationFrame(() => {
      if (savedVertical > 0) {
        if (content.scrollHeight > content.clientHeight) content.scrollTop = savedVertical;
        else if (screen.scrollHeight > screen.clientHeight) screen.scrollTop = savedVertical;
      }
      content.querySelectorAll('.home-section[data-section-type]').forEach(sec => {
        const pos = savedHScroll[sec.dataset.sectionType];
        if (pos > 0) {
          const row = sec.querySelector('.home-cards-scroll');
          if (row) row.scrollLeft = pos;
        }
      });
    });
  }

  /**
   * Build a home section with the appropriate layout based on type.
   * @param {string} title
   * @param {Object[]} items
   * @param {'pinned'|'recents'|'top_played'} type
   */
  function _buildHomeSection(title, items, type) {
    const section = document.createElement('div');
    section.className = 'home-section';
    section.dataset.sectionType = type; // used by renderHome to save/restore scroll position

    const headerEl = document.createElement('div');
    headerEl.className = 'home-section-header';
    const showAllTarget = type === 'recents' ? 'history' : type === 'playlists' ? 'library' : null;
    headerEl.innerHTML = `
      <span class="home-section-title">${title}</span>
      ${showAllTarget ? `<button class="home-section-showall" data-target="${showAllTarget}">${t('show_all')}</button>` : ''}
    `.trim();
    if (showAllTarget) {
      headerEl.querySelector('.home-section-showall').addEventListener('click', () => {
        if (typeof App !== 'undefined') App.onNavClick?.(showAllTarget);
      });
    }
    section.appendChild(headerEl);

    // Empty state per section
    if (items.length === 0) {
      const ph = document.createElement('div');
      ph.className = 'home-section-empty';
      ph.textContent =
        type === 'pinned'    ? t('empty_pinned') :
        type === 'top_played'? t('empty_top_played') :
        type === 'stations'  ? t('empty_stations') :
        title === t('recents_folders') ? t('empty_recents_folders') :
                               t('empty_recents_songs');
      section.appendChild(ph);
      return section;
    }

    if (type === 'pinned') {
      // 2-column wide-card grid — folders first, then songs
      const grid = document.createElement('div');
      grid.className = 'pinned-grid';
      const sorted = [...items].sort((a, b) => {
        const aFolder = (a.isFolder || a.type === 'folder') ? 0 : 1;
        const bFolder = (b.isFolder || b.type === 'folder') ? 0 : 1;
        return aFolder - bFolder;
      });
      sorted.forEach(item => grid.appendChild(_buildPinnedCard(item)));
      section.appendChild(grid);

    } else if (type === 'top_played') {
      // Numbered ranked list
      const list = document.createElement('div');
      list.className = 'top-list';
      items.slice(0, 12).forEach((item, i) => list.appendChild(_buildTopPlayedItem(item, i + 1)));
      section.appendChild(list);

    } else if (type === 'playlists') {
      // Playlists: horizontal scroll with mosaic-cover cards
      const scroll = document.createElement('div');
      scroll.className = 'home-cards-scroll';
      items.forEach(pl => scroll.appendChild(_buildPlaylistHomeCard(pl)));
      section.appendChild(scroll);
      _bindDragScroll(scroll);

    } else if (type === 'stations') {
      // Radio stations: horizontal scroll with circular cards (name only, no city)
      const scroll = document.createElement('div');
      scroll.className = 'home-cards-scroll';
      items.forEach(st => scroll.appendChild(_buildStationHomeCard(st)));
      section.appendChild(scroll);
      _bindDragScroll(scroll);

    } else {
      // recents: horizontal square-card scroll
      const scroll = document.createElement('div');
      scroll.className = 'home-cards-scroll';
      items.forEach(item => scroll.appendChild(_buildHomeCard(item)));
      section.appendChild(scroll);
      // Enable mouse-drag scrolling (desktop)
      _bindDragScroll(scroll);
    }

    return section;
  }

  /** Pinned card: cover art (or colored square for folders) + play overlay + name + 3-dot */
  function _buildPinnedCard(item) {
    const card = document.createElement('div');
    card.className = 'pinned-card';

    const isFolder   = item.isFolder || item.type === 'folder';
    const folderType = item.folderType || null; // 'album' | 'collection' | null

    // Determine type label and banner color
    // Songs → green | Albums (from library) → purple | Collections (from library) → blue | Folders (from browse) → orange
    let bannerLabel, bannerBg, bannerColor;
    if (!isFolder) {
      bannerLabel = t('item_type_song');
      bannerBg    = 'rgba(62,207,122,0.22)';
      bannerColor = '#3ECF7A';
    } else if (folderType === 'album') {
      bannerLabel = t('lbl_album_chip');
      bannerBg    = 'rgba(139,92,246,0.22)';
      bannerColor = '#a78bfa';
    } else if (folderType === 'collection') {
      bannerLabel = t('lbl_collection');
      bannerBg    = 'rgba(74,136,245,0.22)';
      bannerColor = '#4a88f5';
    } else {
      bannerLabel = t('item_type_folder');
      bannerBg    = 'rgba(232,160,32,0.22)';
      bannerColor = '#e8a020';
    }

    // Flat background for the art square
    const bg = isFolder ? '#1E3A5F' : '#1E4040';

    // Cover art: show for songs AND album/collection folders (cover URL stored at pin time)
    const storedUrl = (item.thumbnailUrl || item.thumbnailLink || null);
    const imgHtml   = storedUrl ? `<img class="pinned-art-img" src="${escHtml(storedUrl)}" alt="" onerror="this.style.display='none';this.nextElementSibling.style.display=''">` : '';
    const iconHtml  = isFolder
      ? `<div class="pinned-art-icon"${storedUrl ? ' style="display:none"' : ''}>${iconFolder(26)}</div>`
      : storedUrl
        ? `<div class="pinned-art-icon" style="display:none">${iconMusicNote(24)}</div>`
        : `<div class="pinned-art-icon">${iconMusicNote(24)}</div>`;

    const artist = item.artist || '';

    card.innerHTML = `
      <div class="pinned-card-art" data-id="${escHtml(item.id)}" style="background:${bg}">
        ${imgHtml}${iconHtml}
        <div class="pinned-art-play">${iconPlay(13)}</div>
        ${_sdChipHtml(item)}
      </div>
      <div class="pinned-card-type-banner" style="background:${bannerBg}">
        <span style="color:${bannerColor}">${bannerLabel}</span>
      </div>
      <div class="pinned-card-info">
        <span class="pinned-card-name">${escHtml(item.displayName || item.name)}</span>
        ${artist ? `<span class="pinned-card-artist">${escHtml(artist)}</span>` : ''}
      </div>
      <button class="btn-more pinned-card-more" aria-label="Más opciones">${iconDots(14)}</button>
    `;

    // Art square → immediate playback
    card.querySelector('.pinned-card-art').addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof App === 'undefined') return;
      if (isFolder) {
        App.onFolderPlay(item);
      } else {
        if (typeof Player !== 'undefined') Player.setQueue([item], 0);
      }
    });

    // 3-dot button → context menu (anchored to button)
    card.querySelector('.pinned-card-more').addEventListener('click', (e) => {
      e.stopPropagation();
      showContextMenu(e, 'pinned', item);
    });

    // Name / card body → navigate (open folder or play song)
    card.addEventListener('click', (e) => {
      if (e.target.closest('.pinned-card-more') || e.target.closest('.pinned-card-art')) return;
      if (typeof App !== 'undefined') App.onHomeCardClick(item);
    });

    return card;
  }

  /** Ranked top-played list item: rank + cover + title + artist + album + year + count */
  function _buildTopPlayedItem(item, rank) {
    const el = document.createElement('div');
    el.className = 'top-list-item';
    el.dataset.id = item.id;

    const isFolder = item.isFolder || item.type === 'folder';

    // Prefer ID3 cover, fall back to Drive thumbnail
    const meta    = (typeof Meta !== 'undefined') ? Meta.getCached(item.id) : null;
    const title   = meta?.title  || item.displayName || item.name || '—';
    const artist  = meta?.artist || item.artist  || '';
    const album   = meta?.album  || item.album   || item.albumName || '';
    const year    = meta?.year   || item.year    || '';
    const coverSrc = meta?.coverUrl || item.coverUrl || item.thumbnailUrl || item.thumbnailLink || '';

    const thumbHtml = `<div style="display:flex;align-items:center;justify-content:center;color:var(--text-disabled)">${isFolder ? iconFolder(18) : iconMusicNote(18)}</div>${coverSrc ? `<img src="${escHtml(coverSrc)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}`;

    // Secondary line: artist | album · year (only non-empty parts)
    const metaParts = [artist, [album, year].filter(Boolean).join(' · ')].filter(Boolean);
    const metaLine  = metaParts.join(' — ');

    el.innerHTML = `
      <span class="top-list-rank">${rank}</span>
      <div class="top-list-thumb">
        ${thumbHtml}
        ${_sdChipHtml(item)}
        <div class="eq-bars"><div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div></div>
      </div>
      <div class="top-list-info">
        <div class="top-list-title">${escHtml(title)}</div>
        ${metaLine ? `<div class="top-list-meta">${escHtml(metaLine)}</div>` : ''}
      </div>
      ${item.playCount ? `<span class="top-list-count">${item.playCount}</span>` : ''}
      <button class="btn-more" aria-label="Más opciones">${iconDots()}</button>
    `;

    el.addEventListener('click', (e) => {
      if (e.target.closest('.btn-more')) return;
      if (typeof App !== 'undefined') App.onHomeCardClick(item);
    });

    el.querySelector('.btn-more')?.addEventListener('click', (e) => {
      e.stopPropagation();
      showContextMenu(e, 'top_played', item);
    });

    return el;
  }

  function _buildHomeCard(item) {
    const card = document.createElement('div');
    card.className = 'home-card';
    card.dataset.id = item.id;

    const isFolder = item.isFolder || item.type === 'folder';

    const coverSrc = item.thumbnailUrl || item.thumbnailLink || null;
    const artist = item.artist || '';
    card.innerHTML = `
      <div class="home-card-art">
        ${coverSrc
          ? `<img src="${escHtml(coverSrc)}" alt="" loading="lazy" draggable="false" onerror="this.style.display='none';this.nextElementSibling.style.display=''"><div class="folder-icon-placeholder" style="display:none;color:var(--text-disabled)">${isFolder ? iconFolder(32) : iconMusicNote(28)}</div>`
          : isFolder
            ? `<div class="folder-icon-placeholder">${iconFolder(32)}</div>`
            : `<div class="folder-icon-placeholder" style="color:var(--text-disabled)">${iconMusicNote(28)}</div>`
        }
        ${_sdChipHtml(item)}
        <button class="home-card-play-btn" aria-label="Reproducir" tabindex="-1">
          <div class="play-btn-circle">${iconPlay(17)}</div>
        </button>
      </div>
      <button class="home-card-more" aria-label="Más opciones">${iconDots(14)}</button>
      <div class="home-card-name">${escHtml(item.displayName || item.name || '—')}</div>
      ${artist && !isFolder ? `<div class="home-card-sub">${escHtml(artist)}</div>` : ''}
    `;

    card.querySelector('.home-card-more').addEventListener('click', (e) => {
      e.stopPropagation();
      showContextMenu(e, isFolder ? 'home_folder' : 'home_song', item);
    });

    card.querySelector('.home-card-play-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof App !== 'undefined') App.onHomeCardClick(item);
    });

    card.addEventListener('click', (e) => {
      if (e.target.closest('.home-card-more')) return;
      if (e.target.closest('.home-card-play-btn')) return;
      if (typeof App !== 'undefined') App.onHomeCardClick(item);
    });

    return card;
  }

  /** Playlist home card: 2×2 mosaic cover + name + song count */
  function _buildPlaylistHomeCard(pl) {
    const card = document.createElement('div');
    card.className = 'home-card';
    card.dataset.plid = pl.id;

    const covers = pl.resolvedCovers || [];
    const count  = pl.songIds ? pl.songIds.length : 0;

    const _iconList = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M3 6h18v2H3V6zm0 5h18v2H3v-2zm0 5h18v2H3v-2z"/></svg>`;

    card.innerHTML = `
      <div class="home-card-art home-card-art--mosaic">
        ${_buildPlaylistMosaic(covers, pl.name)}
        <button class="home-card-play-btn" aria-label="Abrir playlist" tabindex="-1">
          <div class="play-btn-circle">${_iconList}</div>
        </button>
      </div>
      <div class="home-card-name">${escHtml(pl.name || '—')}</div>
      <div class="home-card-sub">${count} ${count === 1 ? 'canción' : 'canciones'}</div>
    `;

    card.querySelector('.home-card-play-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof App !== 'undefined') App.onPlaylistHomeCardClick(pl);
    });

    card.addEventListener('click', (e) => {
      if (e.target.closest('.home-card-play-btn')) return;
      if (typeof App !== 'undefined') App.onPlaylistHomeCardClick(pl);
    });

    return card;
  }

  /** Deterministic hue for a station's circular avatar, derived from its name. */
  function _stationColor(name) {
    let hash = 0;
    const s = name || '';
    for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
    const hue = hash % 360;
    return `hsl(${hue}, 55%, 42%)`;
  }

  /** Radio station home card: circular avatar + name only (city omitted per spec). */
  function _buildStationHomeCard(station) {
    const card = document.createElement('div');
    card.className = 'home-card';
    card.dataset.id = station.id;

    const bg = _stationColor(station.name);
    // Real station logo overlays the colored avatar; removed on load error so the
    // colored circle + radio icon show through underneath (same fallback as the Radio list row).
    const logoImgHtml = station.logo
      ? `<img class="home-card-art-logo-img" src="${escHtml(station.logo)}" alt="" loading="lazy">`
      : '';

    card.innerHTML = `
      <div class="home-card-art home-card-art--circle" style="background:${bg}">
        <div class="folder-icon-placeholder" style="color:rgba(255,255,255,0.9)">${iconRadio(28)}</div>
        ${logoImgHtml}
        <button class="home-card-play-btn" aria-label="Reproducir" tabindex="-1">
          <div class="play-btn-circle">${iconPlay(17)}</div>
        </button>
      </div>
      <button class="home-card-more" aria-label="Más opciones">${iconDots(14)}</button>
      <div class="home-card-name" style="text-align:center">${escHtml(station.name || '—')}</div>
    `;

    const logoImgEl = card.querySelector('.home-card-art-logo-img');
    if (logoImgEl) {
      logoImgEl.addEventListener('error', () => logoImgEl.remove(), { once: true });
    }

    card.querySelector('.home-card-more').addEventListener('click', (e) => {
      e.stopPropagation();
      showContextMenu(e, 'home_station', station);
    });

    card.querySelector('.home-card-play-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof App !== 'undefined') App.onRadioStationClick?.(station);
    });

    card.addEventListener('click', (e) => {
      if (e.target.closest('.home-card-more')) return;
      if (e.target.closest('.home-card-play-btn')) return;
      if (typeof App !== 'undefined') App.onRadioStationClick?.(station);
    });

    return card;
  }

  /* ── Radio Emisoras screen ───────────────────────────────── */

  /**
   * Render the Radio screen's station list (filtered/all).
   * @param {Object[]} stations - station objects { id, name, city, url, urls, isFavorite }
   */
  function renderRadioList(stations, { emptyMessage } = {}) {
    const container = document.getElementById('radio-list');
    if (!container) return;
    container.innerHTML = '';

    if (!stations || stations.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'home-section-empty';
      empty.style.padding = '32px 16px';
      // Per-tab message (e.g. "Favoritas"/"Borradas" vacías) when given,
      // otherwise the generic "no results" message (used by "Emisoras" + search).
      empty.textContent = emptyMessage || t('no_results');
      container.appendChild(empty);
      return;
    }

    stations.forEach(station => container.appendChild(_buildRadioRow(station)));
  }

  /**
   * v3.5.671: lista de la pestaña "Grabaciones" del Radio.
   * @param {Object[]} recs - grabaciones { id, name, stationId, stationName, startedAt, durationMs, size, … }
   * @param {{emptyMessage?:string, filterName?:string, onClearFilter?:Function}} opts
   */
  function renderRadioRecordings(recs, { emptyMessage, filterName, onClearFilter } = {}) {
    const container = document.getElementById('radio-list');
    if (!container) return;
    container.innerHTML = '';

    if (filterName) {
      const chip = document.createElement('div');
      chip.className = 'radio-rec-filter';
      chip.innerHTML = `<span>${escHtml(t('radio_rec_filter_label'))}: ${escHtml(filterName)}</span>
        <button aria-label="✕"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button>`;
      chip.querySelector('button').addEventListener('click', () => onClearFilter?.());
      container.appendChild(chip);
    }

    if (!recs || recs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'home-section-empty';
      empty.style.padding = '32px 16px';
      empty.textContent = emptyMessage || t('empty_radio_recordings');
      container.appendChild(empty);
      return;
    }
    recs.forEach(rec => container.appendChild(_buildRadioRecRow(rec, recs)));
  }

  function _buildRadioRecRow(rec, allRecs) {
    const el = document.createElement('div');
    el.className = 'top-list-item';
    el.dataset.id = rec.id;

    const catalog = (typeof RadioStations !== 'undefined') ? RadioStations.STATIONS : [];
    const st   = catalog.find(s => s.id === rec.stationId);
    const name = rec.stationName || st?.name || '—';
    const bg   = _stationColor(name);
    const fallbackThumb = `<div class="top-list-thumb top-list-thumb--radio" style="background:${bg}"><div style="display:flex;align-items:center;justify-content:center;color:rgba(255,255,255,0.9)">${iconRadio(20)}</div></div>`;
    const thumbHtml = st?.logo
      ? `<div class="top-list-thumb top-list-thumb--radio-logo"><img src="${escHtml(st.logo)}" alt="" loading="lazy"></div>`
      : fallbackThumb;

    let when = '';
    if (rec.startedAt) {
      try {
        when = new Date(rec.startedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      } catch (_) { when = new Date(rec.startedAt).toLocaleString(); }
    }
    const parts = [name];
    if (rec.title && when) parts.push(when); // renombrada: el título ocupa la línea principal, la fecha pasa aquí
    if (rec.durationMs > 0) parts.push(formatTime(Math.round(rec.durationMs / 1000)));
    if (rec.size > 0)       parts.push(`${(rec.size / 1048576).toFixed(1)} MB`);

    el.innerHTML = `
      ${thumbHtml}
      <div class="top-list-info">
        <div class="top-list-title">${escHtml(rec.title || when || rec.name || '—')}</div>
        <div class="top-list-meta">${escHtml(parts.join(' · '))}</div>
      </div>
      <button class="btn-more" aria-label="Más opciones">${iconDots()}</button>
    `;

    const logoImg = el.querySelector('.top-list-thumb--radio-logo img');
    if (logoImg) {
      logoImg.addEventListener('error', () => {
        const thumbEl = el.querySelector('.top-list-thumb--radio-logo');
        if (thumbEl) thumbEl.outerHTML = fallbackThumb;
      }, { once: true });
    }

    el.addEventListener('click', (e) => {
      if (e.target.closest('.btn-more')) return;
      if (typeof App !== 'undefined') App.onRadioRecordingClick?.(rec, allRecs);
    });
    el.querySelector('.btn-more')?.addEventListener('click', (e) => {
      e.stopPropagation();
      showContextMenu(e, 'radio_recording', rec);
    });
    return el;
  }

  /** Radio station list row (search screen): colored circular avatar + name + city + 3-dot. */
  function _buildRadioRow(station) {
    const el = document.createElement('div');
    el.className = 'top-list-item';
    el.dataset.id = station.id;

    const bg = _stationColor(station.name);
    const fallbackThumb = `<div class="top-list-thumb top-list-thumb--radio" style="background:${bg}"><div style="display:flex;align-items:center;justify-content:center;color:rgba(255,255,255,0.9)">${iconRadio(20)}</div></div>`;
    // Real station logo when the catalog has one (see radio-stations.js "logo" field);
    // falls back to the colored circular avatar + radio icon on load error or when absent.
    const thumbHtml = station.logo
      ? `<div class="top-list-thumb top-list-thumb--radio-logo"><img src="${escHtml(station.logo)}" alt="" loading="lazy"></div>`
      : fallbackThumb;

    el.innerHTML = `
      ${thumbHtml}
      <div class="top-list-info">
        <div class="top-list-title">${escHtml(station.name || '—')}</div>
        ${station.city ? `<div class="top-list-meta">${escHtml(station.city)}</div>` : ''}
      </div>
      <button class="btn-more" aria-label="Más opciones">${iconDots()}</button>
    `;

    const logoImg = el.querySelector('.top-list-thumb--radio-logo img');
    if (logoImg) {
      logoImg.addEventListener('error', () => {
        const thumbEl = el.querySelector('.top-list-thumb--radio-logo');
        if (thumbEl) thumbEl.outerHTML = fallbackThumb;
      }, { once: true });
    }

    el.addEventListener('click', (e) => {
      if (e.target.closest('.btn-more')) return;
      if (typeof App !== 'undefined') App.onRadioStationClick?.(station);
    });

    el.querySelector('.btn-more')?.addEventListener('click', (e) => {
      e.stopPropagation();
      showContextMenu(e, 'radio_station', station);
    });

    return el;
  }

  /* ── History screen ──────────────────────────────────────── */

  /**
   * Render the Historial screen with a top-list style numbered list.
   * @param {Object[]} items - history items from DB.getHistory()
   */
  function renderHistory(items) {
    const container = document.getElementById('history-list');
    if (!container) return;
    container.innerHTML = '';

    if (!items || items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'home-section-empty';
      empty.style.padding = '32px 16px';
      empty.textContent = t('empty_history');
      container.appendChild(empty);
      return;
    }

    items.forEach((item, i) => {
      const el = _buildHistoryItem(item, i + 1, items);
      container.appendChild(el);
    });
  }

  /** Build a single history list item (same appearance as top-played). */
  function _buildHistoryItem(item, rank, allItems = []) {
    const el = document.createElement('div');
    el.className = 'top-list-item';
    el.dataset.id = item.id;

    // Prefer in-memory Meta cache (current session), then use the pre-enriched
    // item fields (artist/albumName/displayName already merged with DB metadata
    // by _loadHistory before this function is called).
    const inMem    = (typeof Meta !== 'undefined') ? Meta.getCached(item.id) : null;
    const title    = inMem?.title  || item.displayName || item.name || '—';
    const artist   = inMem?.artist || item.artist   || '';
    const album    = inMem?.album  || item.albumName || '';
    const year     = inMem?.year   || item.year      || '';
    const coverSrc = inMem?.coverUrl || item.thumbnailUrl || '';
    const _durSec  = item.durationSec > 0 ? item.durationSec : (item.durationMs > 0 ? item.durationMs / 1000 : 0);
    const _dur     = _durSec > 0 ? formatTime(Math.round(_durSec)) : '';

    const thumbHtml = `<div style="display:flex;align-items:center;justify-content:center;color:var(--text-disabled)">${iconMusicNote(18)}</div>${coverSrc ? `<img src="${escHtml(coverSrc)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}`;

    // Secondary line: "artist — album · year" (same format as top-played)
    const metaParts = [artist, [album, year].filter(Boolean).join(' · ')].filter(Boolean);
    const metaLine  = metaParts.join(' — ');

    el.innerHTML = `
      <span class="top-list-rank">${rank}</span>
      <div class="top-list-thumb">
        ${thumbHtml}
        ${_sdChipHtml(item)}
        <div class="eq-bars"><div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div></div>
      </div>
      <div class="top-list-info">
        <div class="top-list-title">${escHtml(title)}</div>
        ${metaLine ? `<div class="top-list-meta">${escHtml(metaLine)}</div>` : ''}
      </div>
      ${_dur ? `<span class="top-list-dur">${escHtml(_dur)}</span>` : ''}
      <button class="btn-more" aria-label="Más opciones">${iconDots()}</button>
    `;

    el.addEventListener('click', (e) => {
      if (e.target.closest('.btn-more')) return;
      if (typeof App !== 'undefined') {
        // Load the full history list as the queue, starting at the clicked song
        if (allItems.length > 1 && typeof App.onHistorySongClick === 'function') {
          App.onHistorySongClick(item, allItems);
        } else {
          App.onHomeCardClick(item);
        }
      }
    });

    el.querySelector('.btn-more')?.addEventListener('click', (e) => {
      e.stopPropagation();
      showContextMenu(e, 'history', item);
    });

    return el;
  }

  /* ── Drag-to-scroll for recent cards ────────────────────── */

  /**
   * Enable pointer-drag horizontal scrolling on a .home-cards-scroll element.
   * Attached after the DOM node is created so we call this from renderHome.
   * @param {HTMLElement} el
   */
  function _bindDragScroll(el) {
    if (!el || el._dragBound) return;
    el._dragBound = true;

    // Pointer must travel this many px before we treat it as a drag (not a click).
    const DRAG_THRESHOLD = 6;

    let _pressing     = false;
    let _hasDragged   = false;
    let _startClientX = 0;
    let _scrollLeft   = 0;

    // Listeners attached to document so the drag keeps working even when
    // the pointer leaves the scroll container — without setPointerCapture,
    // which would redirect click events away from the actual card target.
    const _onDocMove = (e) => {
      if (!_pressing) return;
      const dx = e.clientX - _startClientX;
      if (Math.abs(dx) < DRAG_THRESHOLD) return; // still within click tolerance
      _hasDragged         = true;
      el.style.cursor     = 'grabbing';
      el.style.userSelect = 'none';
      el.scrollLeft       = _scrollLeft - dx;
    };

    const _onDocUp = () => {
      if (!_pressing) return;
      _pressing           = false;
      el.style.cursor     = '';
      el.style.userSelect = '';
      document.removeEventListener('pointermove', _onDocMove);
      document.removeEventListener('pointerup',   _onDocUp);
      document.removeEventListener('pointercancel', _onDocUp);
      // _hasDragged stays true until the click event fires and clears it
    };

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('.home-card-more')) return;
      _pressing     = true;
      _hasDragged   = false;
      _startClientX = e.clientX;
      _scrollLeft   = el.scrollLeft;
      // Track pointer globally so drag continues even outside el
      document.addEventListener('pointermove',  _onDocMove);
      document.addEventListener('pointerup',    _onDocUp);
      document.addEventListener('pointercancel', _onDocUp);
    });

    // Suppress click only when a drag actually happened.
    // Capture phase so we run before the card's own listener.
    el.addEventListener('click', (e) => {
      if (_hasDragged) {
        _hasDragged = false;
        e.stopPropagation();
        e.preventDefault();
      }
    }, { capture: true });
  }

  /* ── Browse (Examinar) ───────────────────────────────────── */

  /**
   * Render the breadcrumb trail (file-explorer style).
   * The current folder name is shown prominently in #browse-folder-name.
   * The parent path (all crumbs except current) is shown in .browse-path
   * as small accent-colored clickable chips — they ARE the back navigation.
   * No back button needed.
   *
   * @param {{ id: string, name: string }[]} trail - array from root to current
   */
  function renderBreadcrumb(trail) {
    // ── 1. Update current folder name in header ────────────
    const folderNameEl = document.getElementById('browse-folder-name');
    if (folderNameEl) {
      folderNameEl.textContent = trail.length > 0
        ? trail[trail.length - 1].name
        : 'Mi Drive';
    }

    // ── 1b. Show back button whenever we're inside any folder
    const backBtn = document.getElementById('btn-browse-back');
    if (backBtn) backBtn.style.display = trail.length >= 1 ? '' : 'none';

    // ── 1c. Show folder 3-dot menu whenever we're inside any folder
    const folderMoreBtn = document.getElementById('btn-browse-folder-more');
    if (folderMoreBtn) folderMoreBtn.style.display = trail.length >= 1 ? '' : 'none';

    // ── 2. Render parent path (all crumbs except last) ─────
    const container = document.querySelector('#screen-browse .browse-path');
    if (!container) return;

    container.innerHTML = '';

    const parents = trail.slice(0, -1); // everything before the current folder

    if (parents.length === 0) {
      // At root — no parent trail to show
      container.setAttribute('data-empty', '1');
      return;
    }

    container.removeAttribute('data-empty');

    parents.forEach((crumb, i) => {
      const el = document.createElement('span');
      el.className = 'breadcrumb-item';
      el.textContent = crumb.name;
      el.title = `Ir a "${crumb.name}"`;
      el.addEventListener('click', () => {
        if (typeof App !== 'undefined') App.onBreadcrumbClick(crumb, i);
      });
      container.appendChild(el);

      // Separator after each parent
      const sep = document.createElement('span');
      sep.className = 'breadcrumb-sep';
      sep.textContent = '›';
      container.appendChild(sep);
    });
  }

  /**
   * Render folder contents (folders + files) into the browse screen.
   * @param {DriveItem[]} folders
   * @param {DriveItem[]} files
   * @param {string|null} activeSongId - currently playing song id (for active state)
   */
  function renderFolderContents(folders, files, activeSongId = null) {
    const screen = document.getElementById('screen-browse');
    if (!screen) return;

    // Show rescan button only when folder has audio files
    const rescanBtn = document.getElementById('btn-browse-rescan');
    if (rescanBtn) rescanBtn.style.display = files.length > 0 ? '' : 'none';

    // Explicitly skip #search-results — it shares the browse screen but is a separate container
    let list = screen.querySelector('.item-list:not(#search-results)');
    if (!list) {
      list = document.createElement('div');
      list.className = 'item-list';
      screen.appendChild(list);
    }
    list.innerHTML = '';

    // If a search is currently active (user typed while the async folder load was in flight),
    // keep the list hidden so it never shows behind the search results.
    const _searchNow = document.getElementById('search-input')?.value.trim();
    if (_searchNow) {
      list.style.display = 'none';
      screen.classList.add('search-active'); // ensure CSS class is also in sync
      return;
    }

    if (folders.length === 0 && files.length === 0) {
      list.innerHTML = `<div class="empty-state">${iconFolder(36)}<p>${t('empty_folder')}</p></div>`;
      return;
    }

    // Folders — numbered from 1
    folders.forEach((folder, i) => list.appendChild(_buildFolderRow(folder, i + 1)));

    // Section label if both folders and files
    if (folders.length > 0 && files.length > 0) {
      const label = document.createElement('div');
      label.className = 'section-label';
      label.textContent = t('songs');
      list.appendChild(label);
    }

    // Files — numbers continue from after the folders
    const fileOffset = folders.length;
    files.forEach((file, i) => list.appendChild(_buildSongRow(file, file.id === activeSongId, fileOffset + i + 1)));
  }

  /**
   * Show a subtle "Leyendo…" indicator on a Browse song row while soft scan
   * is fetching/parsing it. Cleared by updateBrowseSongMeta when done.
   * @param {string} fileId
   */
  function markBrowseSongScanning(fileId) {
    const screen = document.getElementById('screen-browse');
    if (!screen) return;
    const row = screen.querySelector(`.song-row[data-id="${CSS.escape(fileId)}"]`);
    if (!row) return;
    const metaEl = row.querySelector('.song-row-meta');
    if (metaEl) metaEl.textContent = 'Leyendo…';
  }

  /**
   * Update the thumbnail image of an already-rendered Browse song row.
   * Called from _onBlobReady when a fresh ID3 cover is found during playback,
   * so the list stays in sync with the player cover.
   * @param {string} fileId
   * @param {string} coverUrl  — object URL from Meta.parse / Meta.injectCover
   */
  function updateBrowseSongThumb(fileId, coverUrl) {
    const screen = document.getElementById('screen-browse');
    if (!screen) return;
    const row = screen.querySelector(`.song-row[data-id="${CSS.escape(fileId)}"]`);
    if (!row) return;
    const thumb = row.querySelector('.song-thumb');
    if (!thumb) return;
    let img = thumb.querySelector('img');
    if (img) {
      img.style.display = '';   // reset any display:none set by a previous onerror
      img.src = coverUrl;
    } else {
      // Placeholder is always present — insert img on top of it (position:absolute via CSS)
      img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.onerror = function() { this.style.display = 'none'; };
      img.src = coverUrl;
      const eqBars = thumb.querySelector('.eq-bars');
      thumb.insertBefore(img, eqBars || null);
    }
  }

  /**
   * Patch the title, artist/album lines of an already-rendered Browse song row.
   * File size/format lives in .song-row-fileinfo and is never touched here.
   * @param {string}      fileId
   * @param {string|null} artist
   * @param {string|null} album
   * @param {string|null} [title]  — song title from ID3; updates .song-row-title if provided
   */
  function updateBrowseSongMeta(fileId, artist, album, title) {
    const screen = document.getElementById('screen-browse');
    if (!screen) return;
    const row = screen.querySelector(`.song-row[data-id="${CSS.escape(fileId)}"]`);
    if (!row) return;
    if (title) {
      const titleEl = row.querySelector('.song-row-title');
      if (titleEl) titleEl.textContent = title;
    }
    const metaEl = row.querySelector('.song-row-meta');
    if (!metaEl) return;
    const _artist   = (artist || '').split(';')[0].trim();
    const _album    = (album  || '').trim();
    const metaText  = [_artist, _album].filter(Boolean).join(' · ');
    // Update only the text span — NOT metaEl.textContent which would wipe
    // the sibling .song-row-meta-dur span and break the flex layout (duration
    // would appear inline next to the text instead of pushed to the right).
    const leftEl = metaEl.querySelector('.song-row-meta-left');
    if (leftEl) {
      leftEl.textContent = metaText;
    } else {
      // Row had no child spans (built with empty meta) — rebuild with proper structure,
      // preserving any .song-row-meta-dur that updateBrowseSongDuration already added.
      const existingDur = metaEl.querySelector('.song-row-meta-dur');
      metaEl.textContent = ''; // clear text node
      const newLeft = document.createElement('span');
      newLeft.className = 'song-row-meta-left';
      newLeft.textContent = metaText;
      metaEl.appendChild(newLeft);
      if (existingDur) metaEl.appendChild(existingDur);
    }
  }

  /**
   * Append the resolved duration to the .song-row-fileinfo cell of a browse row.
   * Called by soft scan after storing durationSec so rows update without needing
   * a folder re-open.
   * @param {string} fileId
   * @param {number} durationSec
   */
  function _applyDurationToRow(row, durationSec) {
    const infoEl = row.querySelector('.song-row-fileinfo');
    if (!infoEl) return;
    let durSpan = infoEl.querySelector('.song-row-fileinfo-dur');
    if (durSpan) return; // already painted
    durSpan = document.createElement('span');
    durSpan.className = 'song-row-fileinfo-dur';
    durSpan.textContent = formatTime(Math.round(durationSec));
    infoEl.appendChild(durSpan);
  }

  function updateLibrarySongDuration(fileId, durationSec) {
    if (!(durationSec > 0)) return;
    const container = document.getElementById('lib-detail-content');
    if (!container) return;
    // Use dataset lookup to avoid CSS.escape issues with Drive IDs starting with digits
    const row = [...container.querySelectorAll('[data-id]')].find(el => el.dataset.id === fileId);
    if (!row) return;
    const durSpan = row.querySelector('.top-list-dur');
    if (durSpan) {
      durSpan.textContent = formatTime(Math.round(durationSec));
      return;
    }
    _applyDurationToRow(row, durationSec);
  }

  function updateBrowseSongDuration(fileId, durationSec) {
    if (!(durationSec > 0)) return;
    const screen = document.getElementById('screen-browse');
    if (!screen) return;
    const row = screen.querySelector(`.song-row[data-id="${CSS.escape(fileId)}"]`);
    if (!row) return;
    // Browse rows use .song-row-meta-dur (middle line), not .song-row-fileinfo-dur
    const metaEl = row.querySelector('.song-row-meta');
    if (!metaEl) return;
    let durSpan = metaEl.querySelector('.song-row-meta-dur');
    if (!durSpan) {
      durSpan = document.createElement('span');
      durSpan.className = 'song-row-meta-dur';
      metaEl.appendChild(durSpan);
    }
    durSpan.textContent = formatTime(Math.round(durationSec));
  }

  /**
   * Update the album/collection chip in the Browse header in real-time.
   * @param {'album'|'collection'|null} type
   */
  function updateBrowseHeaderChip(type) {
    const countEl = document.getElementById('browse-item-count');
    if (!countEl) return;
    let chip = countEl.querySelector('.folder-type-chip');
    if (!type) {
      chip?.remove();
      return;
    }
    const isCollection = type === 'collection';
    const newClass = isCollection
      ? 'folder-type-chip folder-type-chip--collection'
      : 'folder-type-chip folder-type-chip--album';
    if (!chip) {
      chip = document.createElement('span');
      countEl.prepend(chip);
    }
    if (chip.className !== newClass) {
      chip.className   = newClass;
      chip.textContent = isCollection ? t('lbl_collection') : t('lbl_album_chip');
    }
  }

  /**
   * Patch the type chip of an already-rendered browse folder row without
   * re-rendering the whole list. Called immediately after a Move action.
   * @param {string} folderId
   * @param {'album'|'collection'|null} newType  — null removes the chip
   */
  function updateBrowseFolderChip(folderId, newType) {
    const screen = document.getElementById('screen-browse');
    if (!screen) return;
    const row = screen.querySelector(`.folder-row[data-id="${CSS.escape(folderId)}"]`);
    if (!row) return;

    // Keep the data attribute in sync so the next context menu open reads the new type
    if (newType) row.dataset.folderType = newType;
    else         delete row.dataset.folderType;

    // Remove any existing chip
    row.querySelectorAll('.folder-type-chip').forEach(el => el.remove());

    if (!newType) return;

    // Build new chip
    const chip = document.createElement('span');
    if (newType === 'collection') {
      chip.className  = 'folder-type-chip folder-type-chip--collection';
      chip.textContent = t('lbl_collection');
    } else {
      chip.className  = 'folder-type-chip folder-type-chip--album';
      chip.textContent = t('lbl_album_chip');
    }

    // Ensure .folder-row-sub exists; create it if the row had no sub-label before
    let sub = row.querySelector('.folder-row-sub');
    if (!sub) {
      sub = document.createElement('div');
      sub.className = 'folder-row-sub';
      const info = row.querySelector('.folder-row-info') || row;
      info.appendChild(sub);
    }
    sub.prepend(chip);
  }

  function _buildFolderRow(folder, idx) {
    const row = document.createElement('div');
    row.className = 'folder-row';
    row.dataset.id = folder.id;
    // Keep folderType in a data attribute so context menu always reads the live value
    if (folder.folderType) row.dataset.folderType = folder.folderType;

    // Sub-label: song count + optional collection/album chip
    const typeChip = folder.folderType === 'collection'
      ? `<span class="folder-type-chip folder-type-chip--collection">${t('lbl_collection')}</span>`
      : folder.folderType === 'album'
        ? `<span class="folder-type-chip folder-type-chip--album">${t('lbl_album_chip')}</span>`
        : '';
    const subHtml = (folder.songCount || typeChip)
      ? `<div class="folder-row-sub">${typeChip}${folder.songCount ? `${folder.songCount} ${t('songs').toLowerCase()}` : ''}</div>`
      : '';

    const numHtml = idx != null ? `<span class="browse-item-num">${idx}</span>` : '';

    row.innerHTML = `
      ${numHtml}
      <div class="folder-icon">
        ${iconFolder(22)}
        <span class="folder-rescan-dot" style="display:none"></span>
        <span class="folder-manual-dot" style="display:none"></span>
      </div>
      <div class="folder-row-info">
        <div class="folder-row-name">${escHtml(folder.name)}</div>
        ${subHtml}
      </div>
      <button class="btn-more folder-more-btn" aria-label="Más opciones" data-id="${escHtml(folder.id)}">${iconDots()}</button>
      <div class="folder-row-chevron">${iconChevronRight()}</div>
    `;

    row.addEventListener('click', (e) => {
      if (e.target.closest('.btn-more')) return;
      if (typeof App !== 'undefined') App.onFolderClick(folder);
    });

    row.querySelector('.btn-more').addEventListener('click', (e) => {
      e.stopPropagation();
      showContextMenu(e, 'folder', { ...folder, folderType: row.dataset.folderType || folder.folderType });
    });

    // Long-press or right-click for context menu
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showContextMenu(e, 'folder', { ...folder, folderType: row.dataset.folderType || folder.folderType });
    });

    return row;
  }

  /**
   * Chip "SD" para thumbnails de pistas Soundrop. Si el video tiene el
   * embedding restringido (embedBlocked, detectado en la búsqueda vía
   * status.embeddable), incluye un candado DENTRO del mismo chip — avisa
   * antes de tocar play que la canción requerirá conversión.
   */
  function _sdChipLockSvg() {
    return `<svg class="sd-chip-lock" width="8" height="8" viewBox="0 0 24 24" fill="currentColor" aria-label="Restringido"><path d="M18 8h-1V6a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zm-9-2a3 3 0 0 1 6 0v2H9V6z"/></svg>`;
  }

  function _sdChipLockedHtml() {
    // Píldora de dos tonos: "SD" sobre naranja + candado gris oscuro sobre
    // fondo gris casi blanco.
    return `<span class="sd-thumb-chip sd-thumb-chip--locked"><span class="sd-chip-txt">SD</span><span class="sd-chip-lock-seg">${_sdChipLockSvg()}</span></span>`;
  }

  function _sdChipCheckHtml() {
    return `<span class="sd-thumb-chip sd-thumb-chip--saved" title="Ya en tu Drive"><svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>`;
  }

  function _sdChipHtml(item) {
    if (!item?.isSoundrop) {
      // Drive track saved from Soundrop: mostrar check naranja
      return item?.soundropSaved ? _sdChipCheckHtml() : '';
    }
    if (item.sdCached) return _sdChipCheckHtml();
    return item.embedBlocked ? _sdChipLockedHtml() : `<span class="sd-thumb-chip">SD</span>`;
  }

  /**
   * Mutates an existing static chip element (mini/dmp player) to reflect the
   * correct SD state for the current track — avoids replacing the element (which
   * would lose its ID reference).
   */
  function _applyPlayerSdChip(el, track) {
    const isSd    = track?.isSoundrop;
    const isSaved = track?.soundropSaved && !isSd;
    const isCheck = (isSd && track?.sdCached) || isSaved;
    if (!isSd && !isSaved) { el.style.display = 'none'; return; }
    el.style.display = '';
    if (isCheck) {
      el.className = 'sd-thumb-chip sd-thumb-chip--saved';
      el.innerHTML = `<svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    } else {
      el.className = 'sd-thumb-chip';
      el.textContent = 'SD';
    }
  }

  /**
   * Pinta el candado en los chips SD ya renderizados de una pista (search
   * results + queue panel). Llamado cuando la reproducción falla con YT
   * error 101/150 — aprendizaje en vivo de videos bloqueados por licencia
   * que la API reporta como embeddable.
   */
  function markSdTrackBlocked(id) {
    if (!id) return;
    // Cualquier superficie con data-id (search, cola, home cards, history, top played)
    document.querySelectorAll(`[data-id="${CSS.escape(id)}"] .sd-thumb-chip`).forEach(chip => {
      if (chip.classList.contains('sd-thumb-chip--locked')) return;
      chip.outerHTML = _sdChipLockedHtml();
    });
  }

  function _buildSongRow(file, isActive = false, idx) {
    const row = document.createElement('div');
    row.className = 'song-row' + (isActive ? ' active' : '') + (file.isWma ? ' wma' : '');
    row.dataset.id = file.id;

    // Three-line layout: title / artist · album · dur / size · format
    const _ext    = (file.name || '').split('.').pop().toUpperCase();
    const _size   = file.size ? formatBytes(parseInt(file.size, 10)) : '';
    const _durSec = file.durationSec > 0 ? file.durationSec
                  : file.durationMs  > 0 ? file.durationMs / 1000
                  : 0;
    const _dur    = _durSec > 0 ? formatTime(Math.round(_durSec)) : '';
    const _left   = file.isWma ? t('format_unsupported')
                  : file.isSoundrop ? 'YouTube · MP3'
                  : [_size, _ext].filter(Boolean).join(' · ');
    const _artist   = (file.artist || '').split(';')[0].trim(); // strip collaborators
    const _album    = (file.album  || '').trim();
    const _meta     = [_artist, _album].filter(Boolean).join(' · ');

    const numHtml = idx != null ? `<span class="browse-item-num">${idx}</span>` : '';

    row.innerHTML = `
      ${numHtml}
      <div class="song-thumb">
        <div class="thumb-placeholder">${iconMusicNote(20)}</div>
        ${file.thumbnailUrl ? `<img src="${escHtml(file.thumbnailUrl)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
        <div class="eq-bars">
          <div class="eq-bar"></div>
          <div class="eq-bar"></div>
          <div class="eq-bar"></div>
          <div class="eq-bar"></div>
        </div>
        ${_sdChipHtml(file)}
      </div>
      <div class="song-row-info">
        <div class="song-row-title">${escHtml(file.displayName || file.name)}</div>
        <div class="song-row-meta">
          <span class="song-row-meta-left">${escHtml(_meta)}</span>${_dur ? `<span class="song-row-meta-dur">${escHtml(_dur)}</span>` : ''}
        </div>
        <div class="song-row-fileinfo">
          <span class="song-row-fileinfo-left">${escHtml(_left)}</span>
        </div>
      </div>
      ${file.isWma ? `<span class="wma-badge">WMA</span>` : ''}
      <button class="btn-more" aria-label="Más opciones" data-id="${escHtml(file.id)}">${iconDots()}</button>
    `;

    // Register item in App cache so queue-building can resolve it by ID
    if (typeof App !== 'undefined') App._cacheItem(file);

    if (!file.isWma) {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.btn-more')) return;
        if (typeof App !== 'undefined') App.onSongClick(file);
      });

      row.querySelector('.btn-more').addEventListener('click', (e) => {
        e.stopPropagation();
        showContextMenu(e, 'song', file);
      });

      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showContextMenu(e, 'song', file);
      });
    }

    return row;
  }

  /** Mark a song row as the currently active track. */
  function setActiveSongRow(fileId) {
    // EQ bars only appear when audio is actually playing.
    // body.audio-playing is toggled by _onPlayPause and _onTrackChange in app.js.
    const audioPlaying = document.body.classList.contains('audio-playing');
    // Handle both .song-row and .top-list-item rows
    document.querySelectorAll('.song-row, .top-list-item').forEach(row => {
      const isActive = row.dataset.id === fileId;
      row.classList.toggle('active', isActive);
      // EQ bars: only show on the active row while audio is playing
      const eqBars = row.querySelector('.eq-bars');
      if (eqBars) {
        eqBars.style.display = isActive && audioPlaying ? 'flex' : '';
      }
    });
  }

  /* ── Loading / empty states ──────────────────────────────── */

  function showLoading(containerId) {
    const el = document.getElementById(containerId);
    if (!el) return;
    let list = el.querySelector('.item-list');
    if (!list) { list = document.createElement('div'); list.className = 'item-list'; el.appendChild(list); }
    list.innerHTML = `<div class="loading-row"><div class="spinner"></div>${t('loading')}</div>`;
  }

  /* ── Context menu ────────────────────────────────────────── */

  const _ctxMenu = { el: null, target: null };

  /**
   * Show the context menu near the triggering event.
   * @param {MouseEvent|PointerEvent} e
   * @param {'song'|'folder'} type
   * @param {DriveItem} item
   */
  function showContextMenu(e, type, item, options = {}) {
    const menu = document.getElementById('context-menu');
    if (!menu) return;

    _ctxMenu.el     = menu;
    _ctxMenu.target = item;

    // Build items
    menu.innerHTML = '';

    // Helper: is this item (song or folder) inside a collection?
    // Checks item.folderType first (set on folder rows), then falls back to
    // App.isFolderCollection which resolves via the collection cache using
    // folderId, parents[0], or item.id (for folder items where id === folderId).
    const _isCollection = (it) =>
      it.folderType === 'collection' ||
      !!(typeof App !== 'undefined' && App.isFolderCollection?.(it));

    // Shared SVG icons for context menus
    const _iconNext       = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM20 6v12h2V6h-2z"/></svg>`;
    const _iconQueue      = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z"/></svg>`;
    const _iconFolder     = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;
    const _iconArtist     = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>`;
    const _iconRadio      = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3.24 6.15C2.51 6.43 2 7.17 2 8v12c0 1.1.89 2 2 2h16c1.11 0 2-.9 2-2V8c0-1.11-.89-2-2-2H6.3l8.26-3.34L13.65 1 3.24 6.15zM13 18c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>`;
    const _iconEdit       = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm18.71-10.8a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>`;
    const _iconScan       = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9.5 6.5v3h-3v-3h3M11 5H5v6h6V5zm-1.5 9.5v3h-3v-3h3M11 13H5v6h6v-6zm6.5-6.5v3h-3v-3h3M19 5h-6v6h6V5zm-6 8h1.5v1.5H13V13zm1.5 1.5H16V16h-1.5v-1.5zM16 13h1.5v1.5H16V13zm-3 3h1.5v1.5H13V16zm1.5 1.5H16V19h-1.5v-1.5zM16 16h1.5v1.5H16V16zm1.5-1.5H19V16h-1.5v-1.5zm0 3H19V19h-1.5v-1.5zM22 7h-2V4h-3V2h5v5zm0 15v-5h-2v3h-3v2h5zM2 22h5v-2H4v-3H2v5zM2 2v5h2V4h3V2H2z"/></svg>`;
    const _iconAlbum      = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 14.5c-2.49 0-4.5-2.01-4.5-4.5S9.51 7.5 12 7.5s4.5 2.01 4.5 4.5-2.01 4.5-4.5 4.5zm0-5.5c-.55 0-1 .45-1 1s.45 1 1 1 1-.45 1-1-.45-1-1-1z"/></svg>`;
    const _iconCollection = `<svg width="16" height="14" viewBox="0 0 361.54 315.2" fill="currentColor"><path d="M136.81,41.58C61.25,41.58,0,102.83,0,178.39s61.25,136.81,136.81,136.81,136.81-61.25,136.81-136.81S212.37,41.58,136.81,41.58ZM136.81,239.6c-33.8,0-61.21-27.4-61.21-61.21s27.4-61.21,61.21-61.21,61.21,27.4,61.21,61.21-27.4,61.21-61.21,61.21ZM136.81,191.78c-7.39,0-13.39-5.99-13.39-13.39s5.99-13.39,13.39-13.39,13.39,5.99,13.39,13.39-5.99,13.39-13.39,13.39ZM361.54,126.94c0,54.17-33.93,100.4-81.69,118.63,9.59-20.39,14.96-43.16,14.96-67.18,0-78.52-57.28-143.65-132.33-155.91C182.95,8.31,207.8,0,234.6,0c70.11,0,126.94,56.83,126.94,126.94Z"/></svg>`;
    const _iconSdDownload = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>`;
    const _iconRestore    = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>`;

    if (type === 'song') {
      const isSd = !!item.isSoundrop;
      _addCtxItem(menu, iconPlay(14),  t('ctx_play'),    () => { App.onSongClick(item);         hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconNext,     t('play_next'),   () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } Player.insertNext(item);        hideContextMenu(); });
      _addCtxItem(menu, _iconQueue,    t('play_after'),  () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } Player.appendToQueue(item);     hideContextMenu(); });
      if (!isSd && item.artist) _addCtxItem(menu, _iconRadio, t('ctx_artist_radio'), () => { App.onArtistRadio?.(item); hideContextMenu(); });
      _addCtxDivider(menu);
      if (!isSd && item.artist) _addCtxItem(menu, _iconArtist, t('ctx_go_to_artist'), () => { App.onGoToArtist?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _isCollection(item) ? _iconCollection : _iconFolder,
        _isCollection(item) ? t('ctx_go_to_collection') : t('ctx_go_to_album'),
        () => { App.onGoToAlbum?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _iconFolder, t('ctx_go_to_folder'), () => { App.onGoToFolder(item); hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, iconStar(14),  t('add_fav'),     () => { App.onToggleStar(item);         hideContextMenu(); });
      _addCtxItem(menu, iconPlus(14),  t('add_to_pl'),  (e) => { hideContextMenu(); App.onShowPlaylistPicker(e, item); });
      _addCtxItem(menu, iconPin(14),   t('ctx_pin_to_home'), () => { App.onTogglePin(item);       hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconEdit,     t('ctx_edit_song'), () => { hideContextMenu(); openSongEditModal(item); });
      if (isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_sd_download'), () => { App.onSdDownload?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_download'), () => { App.onDownloadToDevice?.(item); hideContextMenu(); });
      if (item._playlistId) {
        _addCtxDivider(menu);
        _addCtxItem(menu, iconTrash(14), t('ctx_remove_from_pl'), () => { App.onRemoveFromPlaylist?.(item.id, item._playlistId); hideContextMenu(); });
      }
      // Delete option — only for items inside the Soundrop folder tree.
      // Fallback to App.isBrowseSoundropCtx() handles cases where _soundropCtx was
      // not set at render time (stale cache, fresh navigation from Recents, etc.)
      if (item._soundropCtx || item.isSoundrop || (typeof App !== 'undefined' && App.isBrowseSoundropCtx?.())) {
        _addCtxDivider(menu);
        // Mover (v3.5.516) — solo archivos reales de Drive (no sd_ virtuales)
        if (!String(item.id || '').startsWith('sd_')) {
          _addCtxItem(menu, _iconFolder, t('ctx_soundrop_move'), (e) => { hideContextMenu(); App.onSoundropMove?.(item); });
        }
        _addCtxItem(menu, iconTrash(14), t('ctx_soundrop_delete'), () => { App.onSoundropDelete?.(item); hideContextMenu(); }, 'destructive');
      }
    }

    if (type === 'folder') {
      _addCtxItem(menu, iconPlay(14),   t('ctx_play'),           () => { App.onFolderPlay(item);              hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconNext,      t('play_next'),          () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } App.onFolderQueue(item, 'next');      hideContextMenu(); });
      _addCtxItem(menu, _iconQueue,     t('play_after'),         () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } App.onFolderQueue(item, 'end');       hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconFolder,    t('ctx_go_to_folder'),   () => { App.onGoToFolder(item);              hideContextMenu(); });
      // "Go to album / Go to collection" — only for folders that have songs (chip visible)
      if (item.folderType === 'album') {
        _addCtxItem(menu, _iconAlbum,      t('ctx_go_to_album'),       () => { App.onGoToLibraryAlbum?.(item);      hideContextMenu(); });
      } else if (_isCollection(item)) {
        _addCtxItem(menu, _iconCollection, t('ctx_go_to_collection'),  () => { App.onGoToLibraryCollection?.(item); hideContextMenu(); });
      }
      _addCtxItem(menu, _iconScan,      t('ctx_send_to_scan'),   () => { App.onSendToScan?.(item);            hideContextMenu(); });
      if (!String(item.id || '').startsWith('sd_')) _addCtxItem(menu, _iconSdDownload, t('ctx_download_zip'), () => { App.onDownloadFolderZip?.(item); hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, iconStar(14),   t('ctx_add_fav_folder'), () => { App.onToggleStar(item);              hideContextMenu(); });
      _addCtxItem(menu, iconPin(14),    t('ctx_pin_to_home'),    () => { App.onTogglePin({ ...item, type: 'folder', isFolder: true, folderType: null }); hideContextMenu(); });
      _addCtxItem(menu, iconPlus(14),   t('add_to_pl'),         (e) => { hideContextMenu(); App.onShowPlaylistPicker(e, item); });
      // "Move to …" — only when the folder has a known classification
      if (_isCollection(item)) {
        _addCtxDivider(menu);
        _addCtxItem(menu, _iconAlbum,      t('ctx_move_to_albums'),      () => { App.onMoveToAlbums?.(item);      hideContextMenu(); });
      } else if (item.folderType === 'album') {
        _addCtxDivider(menu);
        _addCtxItem(menu, _iconCollection, t('ctx_move_to_collections'), () => { App.onMoveToCollections?.(item); hideContextMenu(); });
      }
      // Rename + Delete — only for folders inside the Soundrop tree.
      // Fallback to App.isBrowseSoundropCtx() for cases where _soundropCtx wasn't set.
      if (item._soundropCtx || (typeof App !== 'undefined' && App.isBrowseSoundropCtx?.())) {
        _addCtxDivider(menu);
        // Renombrar (v3.5.519) — el root "Soundrop" no se renombra
        if ((item.name || '').trim().toLowerCase() !== 'soundrop') {
          _addCtxItem(menu, _iconEdit, t('ctx_soundrop_rename'), () => { hideContextMenu(); App.onSoundropRename?.(item); });
        }
        _addCtxItem(menu, iconTrash(14), t('ctx_soundrop_delete'), () => { App.onSoundropDelete?.(item); hideContextMenu(); }, 'destructive');
      }
    }

    if (type === 'pinned') {
      const isFolder = item.isFolder || item.type === 'folder';
      const isSd = !isFolder && !!item.isSoundrop;
      _addCtxItem(menu, iconPlay(14), t('ctx_play'), () => {
        if (isFolder) { App.onFolderPlay(item); }
        else { if (typeof Player !== 'undefined') Player.setQueue([item], 0); }
        hideContextMenu();
      });
      _addCtxDivider(menu);
      if (!isFolder && !isSd && item.artist) _addCtxItem(menu, _iconArtist, t('ctx_go_to_artist'), () => { App.onGoToArtist?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu,
        isFolder ? _iconFolder : (_isCollection(item) ? _iconCollection : _iconFolder),
        isFolder ? t('ctx_go_to_folder') : (_isCollection(item) ? t('ctx_go_to_collection') : t('ctx_go_to_album')),
        () => { isFolder ? App.onGoToFolder(item) : App.onGoToAlbum?.(item); hideContextMenu(); }
      );
      if (!isFolder && !isSd) _addCtxItem(menu, _iconFolder, t('ctx_go_to_folder'), () => { App.onGoToFolder(item); hideContextMenu(); });
      if (isFolder)  _addCtxItem(menu, _iconScan,   t('ctx_send_to_scan'), () => { App.onSendToScan?.(item); hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, iconPin(14), t('ctx_unpin_from_home'), () => {
        App.onTogglePin(item);
        hideContextMenu();
      });
      if (!isFolder) {
        _addCtxDivider(menu);
        _addCtxItem(menu, _iconEdit, t('ctx_edit_song'), () => { hideContextMenu(); openSongEditModal(item); });
        if (isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_sd_download'), () => { App.onSdDownload?.(item); hideContextMenu(); });
        if (!isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_download'), () => { App.onDownloadToDevice?.(item); hideContextMenu(); });
      }
    }

    if (type === 'top_played') {
      const isFolder = item.isFolder || item.type === 'folder';
      const isSd = !isFolder && !!item.isSoundrop;
      _addCtxItem(menu, iconPlay(14), t('ctx_play'), () => {
        if (isFolder) { App.onFolderPlay(item); }
        else { if (typeof Player !== 'undefined') Player.setQueue([item], 0); }
        hideContextMenu();
      });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconNext,  t('play_next'),  () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } isFolder ? App.onFolderQueue(item,'next') : Player.insertNext(item);     hideContextMenu(); });
      _addCtxItem(menu, _iconQueue, t('play_after'), () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } isFolder ? App.onFolderQueue(item,'end')  : Player.appendToQueue(item);  hideContextMenu(); });
      if (!isFolder && !isSd && item.artist) _addCtxItem(menu, _iconRadio, t('ctx_artist_radio'), () => { App.onArtistRadio?.(item); hideContextMenu(); });
      _addCtxDivider(menu);
      if (!isFolder && !isSd && item.artist) _addCtxItem(menu, _iconArtist, t('ctx_go_to_artist'), () => { App.onGoToArtist?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu,
        isFolder ? _iconFolder : (_isCollection(item) ? _iconCollection : _iconFolder),
        isFolder ? t('ctx_go_to_folder') : (_isCollection(item) ? t('ctx_go_to_collection') : t('ctx_go_to_album')),
        () => { isFolder ? App.onGoToFolder(item) : App.onGoToAlbum?.(item); hideContextMenu(); }
      );
      if (!isFolder && !isSd) _addCtxItem(menu, _iconFolder, t('ctx_go_to_folder'), () => { App.onGoToFolder(item); hideContextMenu(); });
      if (isFolder)  _addCtxItem(menu, _iconScan,   t('ctx_send_to_scan'), () => { App.onSendToScan?.(item); hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, iconStar(14), isFolder ? t('ctx_add_fav_folder') : t('add_fav'),
        () => { App.onToggleStar(item); hideContextMenu(); }
      );
      _addCtxItem(menu, iconPlus(14), t('add_to_pl'), (e) => { hideContextMenu(); App.onShowPlaylistPicker(e, item); });
      _addCtxItem(menu, iconPin(14),  t('ctx_pin_to_home'), () => { App.onTogglePin(item); hideContextMenu(); });
      if (!isFolder) {
        _addCtxDivider(menu);
        _addCtxItem(menu, _iconEdit, t('ctx_edit_song'), () => { hideContextMenu(); openSongEditModal(item); });
        if (isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_sd_download'), () => { App.onSdDownload?.(item); hideContextMenu(); });
        if (!isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_download'), () => { App.onDownloadToDevice?.(item); hideContextMenu(); });
      }
      _addCtxDivider(menu);
      _addCtxItem(menu, iconTrash(14), t('ctx_remove_top_played'), () => { App.onRemoveFromTopPlayed?.(item); hideContextMenu(); });
    }

    if (type === 'lib_album') {
      _addCtxItem(menu, iconPlay(14),  t('ctx_play'),         () => { App.onAlbumPlay?.(item);              hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconNext,     t('play_next'),         () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } App.onAlbumQueue?.(item, 'next');     hideContextMenu(); });
      _addCtxItem(menu, _iconQueue,    t('play_after'),        () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } App.onAlbumQueue?.(item, 'end');      hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconFolder,   t('ctx_go_to_folder'), () => { App.onAlbumGoToFolder?.(item);        hideContextMenu(); });
      _addCtxItem(menu, _iconScan,     t('ctx_send_to_scan'), () => { App.onSendToScan?.({ id: item.folderId, name: item.name }); hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, iconPlus(14),  t('add_to_pl'),       (e) => { hideContextMenu(); App.onAlbumShowPlaylistPicker?.(e, item); });
      _addCtxItem(menu, iconPin(14),   t('ctx_pin_to_home'), () => {
        App.onTogglePin({ id: item.folderId, name: item.name, type: 'folder', isFolder: true,
          thumbnailUrl: item.coverUrl || null, folderType: 'album', artist: item.artist || null });
        hideContextMenu();
      });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconCollection, t('ctx_move_to_collections'), () => { App.onMoveToCollections?.(item); hideContextMenu(); });
    }

    if (type === 'lib_collection') {
      _addCtxItem(menu, iconPlay(14),  t('ctx_play'),         () => { App.onCollectionPlay?.(item);         hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconNext,     t('play_next'),         () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } App.onCollectionQueue?.(item, 'next'); hideContextMenu(); });
      _addCtxItem(menu, _iconQueue,    t('play_after'),        () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } App.onCollectionQueue?.(item, 'end');  hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconFolder,   t('ctx_go_to_folder'), () => { App.onAlbumGoToFolder?.({ folderId: item.folderId, name: item.name }); hideContextMenu(); });
      _addCtxItem(menu, _iconScan,     t('ctx_send_to_scan'), () => { App.onSendToScan?.({ id: item.folderId, name: item.name }); hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconEdit,     t('ctx_edit_collection'),    () => { App._openCollectionEditModal?.(item);  hideContextMenu(); });
      _addCtxItem(menu, iconPin(14),   t('ctx_pin_to_home'), () => {
        App.onTogglePin({ id: item.folderId, name: item.name, type: 'folder', isFolder: true,
          thumbnailUrl: item.manualCoverUrl || null, folderType: 'collection' });
        hideContextMenu();
      });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconAlbum,    t('ctx_move_to_albums'),     () => { App.onMoveToAlbums?.(item);            hideContextMenu(); });
    }

    if (type === 'playlist') {
      _addCtxItem(menu, iconPlay(14),  t('ctx_play'),        () => { App.onPlaylistPlay?.(item);           hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconNext,     t('play_next'),       () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } App.onPlaylistQueue?.(item,'next');    hideContextMenu(); });
      _addCtxItem(menu, _iconQueue,    t('play_after'),      () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } App.onPlaylistQueue?.(item,'end');     hideContextMenu(); });
      _addCtxDivider(menu);
      if (item.isYouTube) {
        // YT playlists: read-only — no rename/delete, but can duplicate or copy songs
        _addCtxItem(menu, _iconEdit,      t('ctx_pl_duplicate'),   () => { hideContextMenu(); App.onDuplicatePlaylist?.(item); });
        _addCtxItem(menu, iconPlus(14),   t('ctx_pl_copy_to'),     () => { hideContextMenu(); App.onCopyYTPlaylistTo?.(item); });
      } else {
        _addCtxItem(menu, _iconEdit,     t('ctx_rename'),   () => { hideContextMenu(); App.onRenamePlaylist?.(item); });
        _addCtxItem(menu, iconTrash(14), t('ctx_delete'),   () => { hideContextMenu(); App.onDeletePlaylist?.(item); });
      }
    }

    // ── Recents home cards ───────────────────────────────────────

    if (type === 'home_song') {
      const isSd = !!item.isSoundrop;
      _addCtxItem(menu, iconPlay(14),  t('ctx_play'),           () => { Player.setQueue([item], 0);  hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconNext,     t('play_next'),          () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } Player.insertNext(item);      hideContextMenu(); });
      _addCtxItem(menu, _iconQueue,    t('play_after'),         () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } Player.appendToQueue(item);   hideContextMenu(); });
      if (!isSd && item.artist) _addCtxItem(menu, _iconRadio, t('ctx_artist_radio'), () => { App.onArtistRadio?.(item); hideContextMenu(); });
      _addCtxDivider(menu);
      if (!isSd && item.artist) _addCtxItem(menu, _iconArtist, t('ctx_go_to_artist'), () => { App.onGoToArtist?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _isCollection(item) ? _iconCollection : _iconFolder,
        _isCollection(item) ? t('ctx_go_to_collection') : t('ctx_go_to_album'),
        () => { App.onGoToAlbum?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _iconFolder, t('ctx_go_to_folder'), () => { App.onGoToFolder(item); hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, iconStar(14),  t('ctx_mark_fav'),       () => { App.onToggleStar(item);       hideContextMenu(); });
      _addCtxItem(menu, iconPlus(14),  t('add_to_pl'),         (e) => { hideContextMenu(); App.onShowPlaylistPicker(e, item); });
      _addCtxItem(menu, iconPin(14),   t('ctx_pin_to_home'),    () => { App.onTogglePin(item);        hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconEdit,     t('ctx_edit_song'),      () => { hideContextMenu(); openSongEditModal(item); });
      if (isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_sd_download'), () => { App.onSdDownload?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_download'), () => { App.onDownloadToDevice?.(item); hideContextMenu(); });
      _addCtxItem(menu, iconTrash(14), t('ctx_remove_history'), () => { App.onRemoveFromHistory(item);hideContextMenu(); });
    }

    if (type === 'home_folder') {
      _addCtxItem(menu, iconPlay(14),  t('ctx_play'),           () => { App.onFolderPlay(item);          hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconNext,     t('play_next'),          () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } App.onFolderQueue(item, 'next'); hideContextMenu(); });
      _addCtxItem(menu, _iconQueue,    t('play_after'),         () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } App.onFolderQueue(item, 'end');  hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconFolder,   t('ctx_go_to_folder'),   () => { App.onGoToFolder(item);          hideContextMenu(); });
      _addCtxItem(menu, _iconScan,     t('ctx_send_to_scan'),   () => { App.onSendToScan?.(item);        hideContextMenu(); });
      if (!String(item.id || '').startsWith('sd_')) _addCtxItem(menu, _iconSdDownload, t('ctx_download_zip'), () => { App.onDownloadFolderZip?.(item); hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, iconPin(14),   t('ctx_pin_to_home'),    () => { App.onTogglePin(item);           hideContextMenu(); });
      _addCtxItem(menu, iconTrash(14), t('ctx_remove_history'), () => { App.onRemoveFromHistory(item);   hideContextMenu(); });
    }

    // ── History screen items ─────────────────────────────────────

    if (type === 'history') {
      const isSd = !!item.isSoundrop;
      _addCtxItem(menu, iconPlay(14),  t('ctx_play'),        () => { Player.setQueue([item], 0);  hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconNext,     t('play_next'),       () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } Player.insertNext(item);      hideContextMenu(); });
      _addCtxItem(menu, _iconQueue,    t('play_after'),      () => { if (_blockQueueDuringRadio()) { hideContextMenu(); return; } Player.appendToQueue(item);   hideContextMenu(); });
      if (!isSd && item.artist) _addCtxItem(menu, _iconRadio, t('ctx_artist_radio'), () => { App.onArtistRadio?.(item); hideContextMenu(); });
      _addCtxDivider(menu);
      if (!isSd && item.artist) _addCtxItem(menu, _iconArtist, t('ctx_go_to_artist'), () => { App.onGoToArtist?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _isCollection(item) ? _iconCollection : _iconFolder,
        _isCollection(item) ? t('ctx_go_to_collection') : t('ctx_go_to_album'),
        () => { App.onGoToAlbum?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _iconFolder, t('ctx_go_to_folder'), () => { App.onGoToFolder(item); hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, iconStar(14),  t('add_fav'),         () => { App.onToggleStar(item);       hideContextMenu(); });
      _addCtxItem(menu, iconPlus(14),  t('add_to_pl'),      (e) => { hideContextMenu(); App.onShowPlaylistPicker(e, item); });
      _addCtxDivider(menu);
      _addCtxItem(menu, _iconEdit,     t('ctx_edit_song'),  () => { hideContextMenu(); openSongEditModal(item); });
      if (isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_sd_download'), () => { App.onSdDownload?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_download'), () => { App.onDownloadToDevice?.(item); hideContextMenu(); });
      _addCtxItem(menu, iconTrash(14), t('ctx_remove_history'), () => { App.onRemoveFromHistoryItem(item); hideContextMenu(); });
    }

    // ── Player expanded 3-dot menu ───────────────────────────────

    if (type === 'player_song') {
      const isSd = !!item.isSoundrop;
      if (!isSd && item.artist) _addCtxItem(menu, _iconArtist, t('ctx_go_to_artist'), () => { App.onGoToArtist?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _isCollection(item) ? _iconCollection : _iconFolder,
        _isCollection(item) ? t('ctx_go_to_collection') : t('ctx_go_to_album'),
        () => { App.onGoToAlbum?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _iconFolder, t('ctx_go_to_folder'), () => { App.onGoToFolder?.(item); hideContextMenu(); });
      if (!isSd && item.artist) {
        _addCtxDivider(menu);
        _addCtxItem(menu, _iconRadio, t('ctx_artist_radio'), () => { App.onArtistRadio?.(item); hideContextMenu(); });
      }
      _addCtxDivider(menu);
      _addCtxItem(menu, iconStar(14), t('add_fav'),          () => { App.onToggleStar(item);  hideContextMenu(); });
      _addCtxItem(menu, iconPlus(14), t('add_to_pl'),       (e) => { hideContextMenu(); App.onShowPlaylistPicker(e, item); });
      _addCtxItem(menu, iconPin(14),  t('ctx_pin_to_home'),  () => { App.onTogglePin(item);   hideContextMenu(); });
      if (isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_sd_download'), () => { App.onSdDownload?.(item); hideContextMenu(); });
      if (!isSd) _addCtxItem(menu, _iconSdDownload, t('ctx_download'), () => { App.onDownloadToDevice?.(item); hideContextMenu(); });
    }

    // ── Deep Scan folder rows ────────────────────────────────────

    if (type === 'ds_folder') {
      _addCtxItem(menu, _isCollection(item) ? _iconCollection : _iconFolder,
        _isCollection(item) ? t('ctx_go_to_collection') : t('ctx_go_to_album'),
        () => { App.onGoToAlbum?.(item); hideContextMenu(); });
      _addCtxItem(menu, _iconFolder, t('ctx_go_to_folder'), () => { App.onGoToFolder?.(item); hideContextMenu(); });
      _addCtxDivider(menu);
      const _iconReset  = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>`;
      const _iconRemove = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>`;
      _addCtxItem(menu, _iconReset,  t('ctx_ds_reset_row'),        () => { App.onDsResetRow?.(item);        hideContextMenu(); });
      _addCtxItem(menu, _iconRemove, t('ctx_ds_remove_from_list'), () => { App.onDsRemoveFromList?.(item);  hideContextMenu(); });
    }

    // ── Radio Emisoras menus ─────────────────────────────────────
    // Same 3 actions everywhere a station's 3-dot appears (Radio list rows AND
    // the player's 3-dot while a station is playing — see btn-pexp-more(-hdr)
    // in app.js, which resolves the current station via getRadioStationForMenu
    // before calling showContextMenu with this same 'radio_station' type).

    if (type === 'radio_station') {
      _addCtxItem(menu, iconPin(14), item.isPinned ? t('ctx_unpin_from_home') : t('ctx_pin_to_home'),
        () => { App.onToggleRadioFavorite?.(item); hideContextMenu(); });
      _addCtxItem(menu, iconStar(14), item.isScreenFavorite ? t('ctx_radio_remove_fav') : t('ctx_radio_add_fav'),
        () => { App.onToggleRadioScreenFavorite?.(item); hideContextMenu(); });
      // v3.5.671: solo si esta emisora ya tiene grabaciones → salta a la pestaña
      // "Grabaciones" filtrada por ella.
      if (typeof App !== 'undefined' && App.radioStationHasRecordings?.(item.id)) {
        _addCtxItem(menu, '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="6"/></svg>',
          t('ctx_radio_view_recordings'), () => { App.onViewRadioRecordings?.(item); hideContextMenu(); });
      }
      _addCtxDivider(menu);
      // "Borradas" tab: Delete doesn't apply to an already-deleted station — offer
      // Restore instead so there is a way back to "Emisoras".
      if (item.isHidden) {
        _addCtxItem(menu, _iconRestore, t('ctx_radio_restore'), () => { App.onRestoreRadioStation?.(item); hideContextMenu(); });
      } else {
        _addCtxItem(menu, iconTrash(14), t('ctx_delete'), () => { App.onHideRadioStation?.(item); hideContextMenu(); });
      }
    }

    if (type === 'radio_recording') {
      _addCtxItem(menu, '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
        t('ctx_play'), () => { App.onRadioRecordingClick?.(item); hideContextMenu(); });
      _addCtxItem(menu, _iconEdit, t('ctx_rename'), () => { App.onRenameRadioRecording?.(item); hideContextMenu(); });
      _addCtxDivider(menu);
      _addCtxItem(menu, iconTrash(14), t('ctx_radio_rec_delete'),
        () => { App.onDeleteRadioRecording?.(item); hideContextMenu(); });
    }

    if (type === 'home_station') {
      _addCtxItem(menu, iconPin(14), t('ctx_unpin_from_home'), () => { App.onToggleRadioFavorite?.(item); hideContextMenu(); });
    }

    // Position menu near cursor — measure actual rendered size to avoid overflow
    // Use visualViewport when available: on Android it excludes the system navigation
    // bar, whereas window.innerHeight includes the area behind it.
    const vw = window.visualViewport?.width  || window.innerWidth;
    const vh = window.visualViewport?.height || window.innerHeight;
    const margin = 8;
    // Extra bottom clearance for Android gesture bar / iOS home indicator
    const safeBottom = margin + 16;

    // v3.5.522: auto-anclaje — si el disparo vino de un botón 3-dot, anclar el
    // menú al BOTÓN (no al cursor). Antes, con menús altos (canciones Soundrop
    // tienen ~14 entradas) el clamp vertical empujaba el menú lejos del botón.
    if (!options.anchorRect && e?.target?.closest) {
      const btn = e.target.closest('.btn-more, .home-card-more, .pl-item-more');
      if (btn) options = { ...options, anchorRect: btn.getBoundingClientRect(), anchorGap: options.anchorGap ?? 4 };
    }

    // Render off-screen first so we can measure real menu dimensions.
    // v3.5.526: CRÍTICO resetear right ANTES de medir — si quedó un right:px
    // de una apertura anclada anterior, el menú se estira de left:-9999 hasta
    // ese right → offsetWidth ≈ 10000 → el clamp pegaba TODOS los menús al
    // borde de la ventana.
    menu.style.left       = '-9999px';
    menu.style.top        = '-9999px';
    menu.style.right      = 'auto';
    menu.style.visibility = 'hidden';
    menu.classList.add('visible');

    const mw = menu.offsetWidth  || 200;
    const mh = menu.offsetHeight || 200;

    menu.style.visibility = '';

    // v3.5.522: colocación vertical con FLIP — si el menú no cabe hacia abajo,
    // se abre hacia ARRIBA del ancla/cursor; solo si tampoco cabe arriba se
    // clampa (y el max-height con scroll interno del CSS hace el resto).
    const _placeY = (anchorTop, anchorBottom, gap) => {
      let y = anchorBottom + gap;
      if (y + mh > vh - safeBottom) {
        const yAbove = anchorTop - gap - mh;
        if (yAbove >= margin) return yAbove;
        y = Math.min(y, vh - mh - safeBottom);
      }
      return Math.max(margin, y);
    };

    if (options.anchorRect) {
      // Anchor mode: use CSS `right` so the menu's right edge locks to the
      // button's right edge regardless of menu width or viewport size.
      // Must use window.innerWidth (layout viewport), NOT visualViewport.width,
      // because getBoundingClientRect() is in layout-viewport coordinates.
      const ar  = options.anchorRect;
      const gap = options.anchorGap ?? 4;
      const lw  = window.innerWidth;  // layout viewport width (same space as getBoundingClientRect)
      // rightOffset = distance from menu's right edge to viewport's right edge.
      // Start by aligning menu's right edge with button's right edge.
      // Clamp so menu never overflows right (rightOffset >= margin)
      // or left (menu left edge = lw - rightOffset - mw >= margin
      //          → rightOffset <= lw - margin - mw).
      let rightOffset = lw - ar.right;
      rightOffset = Math.max(margin, rightOffset);                   // no right overflow
      rightOffset = Math.min(rightOffset, lw - margin - mw);        // no left overflow
      rightOffset = Math.max(margin, rightOffset);                   // safety: if viewport < mw+2*margin
      const y = _placeY(ar.top, ar.bottom, gap);
      menu.style.right = `${rightOffset}px`;
      menu.style.left  = 'auto';
      menu.style.top   = `${y}px`;
    } else {
      let x = e.clientX || (e.touches?.[0]?.clientX || 0);
      let cy = e.clientY || (e.touches?.[0]?.clientY || 0);
      // Clamp so the menu never overflows the visible viewport
      x = Math.min(x, vw - mw - margin);
      x = Math.max(margin, x);
      const y = _placeY(cy, cy, 2);
      menu.style.right = 'auto';
      menu.style.left  = `${x}px`;
      menu.style.top   = `${y}px`;
    }

    // Click outside → dismiss.
    // Use capture phase so stopPropagation() in child handlers doesn't prevent closing.
    // rAF defers to next frame so the click that opened the menu doesn't immediately
    // re-trigger hideContextMenu.
    // v3.5.522: dismiss por WHEEL/TOUCHMOVE (scroll intencional del usuario) en
    // vez de 'scroll' — el evento 'scroll' en capture también lo disparan los
    // scrolls PROGRAMÁTICOS (p. ej. el render diferencial del Home restaurando
    // el scrollLeft de sus secciones) y cerraba el menú al instante: el primer
    // tap en el 3-dot del Home "no abría" (abría y se cerraba en el mismo frame).
    requestAnimationFrame(() => {
      document.addEventListener('click',     hideContextMenu, { once: true, capture: true });
      document.addEventListener('wheel',     hideContextMenu, { once: true, capture: true, passive: true });
      document.addEventListener('touchmove', hideContextMenu, { once: true, capture: true, passive: true });
    });
  }

  function hideContextMenu() {
    document.getElementById('context-menu')?.classList.remove('visible');
    document.removeEventListener('click',     hideContextMenu, { capture: true });
    document.removeEventListener('wheel',     hideContextMenu, { capture: true });
    document.removeEventListener('touchmove', hideContextMenu, { capture: true });
  }

  /* ── Song edit modal ─────────────────────────────────────── */

  let _songEditModalInit    = false;
  let _songEditCurrentId   = null;
  let _songEditCurrentItem = null; // full item ref — needed for folderId in "Apply to All"

  function openSongEditModal(item) {
    if (!item?.id) return;
    _songEditCurrentId   = item.id;
    _songEditCurrentItem = item;

    const modal     = document.getElementById('song-edit-modal');
    const nameInp   = document.getElementById('song-edit-name');
    const artistInp = document.getElementById('song-edit-artist');
    const albumInp  = document.getElementById('song-edit-album');
    const yearInp   = document.getElementById('song-edit-year');
    const coverInp  = document.getElementById('song-edit-cover');
    if (!modal) return;

    // Pre-fill with whatever data the item already has (context menu carries it)
    nameInp.value   = item.displayName || item.name || '';
    artistInp.value = item.artist      || '';
    albumInp.value  = item.albumName   || item.album || '';
    yearInp.value   = item.year        || '';
    const safeThumb = (item.thumbnailUrl && !item.thumbnailUrl.startsWith('blob:') && item.thumbnailUrl !== 'id3')
      ? item.thumbnailUrl : '';
    coverInp.value  = safeThumb;

    // Then enrich from DB (artist/album/year may be richer there)
    if (typeof App !== 'undefined' && App.DB) {
      App.DB.getMeta(item.id).then(m => {
        if (!m || _songEditCurrentId !== item.id) return;
        if (m.displayName)  nameInp.value   = m.displayName;
        if (m.artist)       artistInp.value = m.artist;
        if (m.album)        albumInp.value  = m.album;
        if (m.year)         yearInp.value   = m.year;
        const dbThumb = m.thumbnailUrl || m.coverUrl || '';
        if (dbThumb && !dbThumb.startsWith('blob:') && dbThumb !== 'id3') {
          coverInp.value = dbThumb;
        }
      }).catch(() => {});
    }

    modal.style.display = 'flex';
    // Only auto-focus on non-touch devices — on mobile this triggers the virtual
    // keyboard immediately, pushing the modal off-screen before the user has tapped
    // any field. On touch devices the user taps the field they want to edit.
    if (!('ontouchstart' in window) && window.innerWidth > 600) {
      setTimeout(() => nameInp.focus(), 80);
    }

    // Wire up once
    if (!_songEditModalInit) {
      _songEditModalInit = true;

      const _close = () => { modal.style.display = 'none'; _songEditCurrentId = null; _songEditCurrentItem = null; };

      document.getElementById('song-edit-backdrop')?.addEventListener('click', _close);
      document.getElementById('btn-song-edit-cancel')?.addEventListener('click', _close);

      document.getElementById('btn-song-edit-reset-id3')?.addEventListener('click', async () => {
        const id  = _songEditCurrentId;
        if (!id) return;
        const btn = document.getElementById('btn-song-edit-reset-id3');
        btn.disabled = true;
        btn.textContent = t('btn_resetting');
        btn.classList.add('resetting');
        try {
          await App.onSongResetId3?.(id);
          btn.classList.remove('resetting');
          btn.textContent = '✓ ID3';
          setTimeout(() => { _close(); btn.disabled = false; btn.textContent = t('btn_reset_id3'); }, 900);
        } catch {
          btn.disabled = false;
          btn.textContent = t('btn_reset_id3');
          btn.classList.remove('resetting');
        }
      });

      document.getElementById('btn-song-edit-save')?.addEventListener('click', async () => {
        const id = _songEditCurrentId;
        if (!id) return;
        const saveBtn = document.getElementById('btn-song-edit-save');
        saveBtn.disabled = true;
        saveBtn.textContent = t('saving');
        try {
          const patch = {
            displayName: nameInp.value.trim()   || undefined,
            artist:      artistInp.value.trim() || undefined,
            album:       albumInp.value.trim()  || undefined,
            year:        yearInp.value.trim()   || undefined,
            coverUrl:    coverInp.value.trim()  || undefined,
          };
          await App.onSongEdit?.(id, patch);
          saveBtn.textContent = t('saved_ok');
          setTimeout(() => { _close(); saveBtn.disabled = false; saveBtn.textContent = t('confirm_btn'); }, 900);
        } catch {
          saveBtn.disabled = false;
          saveBtn.textContent = t('confirm_btn');
        }
      });

      // "Apply to All" for year — applies the entered year to every song in the same album.
      // Uses the folderId stored on _songEditCurrentItem (set alongside _songEditCurrentId).
      document.getElementById('btn-song-edit-year-apply')?.addEventListener('click', async () => {
        const year = yearInp.value.trim();
        if (!year) return;
        const folderId = _songEditCurrentItem?.folderId || _songEditCurrentItem?.parents?.[0] || null;
        if (!folderId) { UI.showToast?.(t('lbl_album') + ' ?', 'error'); return; }
        const btn  = document.getElementById('btn-song-edit-year-apply');
        const orig = btn.textContent;
        btn.disabled = true; btn.textContent = '…';
        try {
          await App.onAlbumEdit?.(folderId, { year }, null);
          btn.textContent = '✓';
          setTimeout(() => { btn.disabled = false; btn.textContent = orig; }, 1500);
        } catch {
          btn.disabled = false; btn.textContent = orig;
        }
      });

      // Keyboard: Escape closes
      modal.addEventListener('keydown', e => { if (e.key === 'Escape') _close(); });

      // Autocomplete for artist and album fields
      if (typeof App !== 'undefined' && App.getMetaSuggestions) {
        _attachAutocomplete(artistInp, () => App.getMetaSuggestions().then(s => s.artists));
        _attachAutocomplete(albumInp,  () => App.getMetaSuggestions().then(s => s.albums));
      }
    }
  }

  /* ── Playlist picker ─────────────────────────────────────── */

  let _plPickerPendingItem = null;
  let _plPickerAllPlaylists = [];
  let _plPickerInitialized  = false;

  function _initPlaylistPicker() {
    if (_plPickerInitialized) return;
    _plPickerInitialized = true;

    // Search input → filter list in real-time
    document.getElementById('pl-picker-input')?.addEventListener('input', (e) => {
      const term = norm(e.target.value.trim());
      const filtered = term
        ? _plPickerAllPlaylists.filter(pl => norm(pl.name).includes(term))
        : _plPickerAllPlaylists;
      _renderPickerList(filtered);
      const clearBtn = document.getElementById('btn-pl-picker-clear');
      if (clearBtn) clearBtn.style.display = e.target.value ? '' : 'none';
    });

    // Playlist picker: search clear button
    document.getElementById('btn-pl-picker-clear')?.addEventListener('click', () => {
      const input = document.getElementById('pl-picker-input');
      if (input) { input.value = ''; input.focus(); }
      const clearBtn = document.getElementById('btn-pl-picker-clear');
      if (clearBtn) clearBtn.style.display = 'none';
      _renderPickerList(_plPickerAllPlaylists);
    });

    // "Nueva playlist" row → show inline create input
    document.getElementById('pl-picker-new')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const createRow = document.getElementById('pl-picker-create');
      const newRow    = document.getElementById('pl-picker-new');
      const input     = document.getElementById('pl-picker-create-input');
      if (!createRow) return;
      createRow.classList.add('visible');
      newRow.style.display = 'none';
      input?.focus();
    });

    // Confirm create (button click)
    document.getElementById('pl-picker-create-confirm')?.addEventListener('click', (e) => {
      e.stopPropagation();
      _confirmCreatePlaylist();
    });

    // Confirm create (Enter key)
    document.getElementById('pl-picker-create-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.stopPropagation(); _confirmCreatePlaylist(); }
      if (e.key === 'Escape') { hidePlaylistPicker(); }
    });

    // Search Escape → close picker
    document.getElementById('pl-picker-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') hidePlaylistPicker();
    });
  }

  function _confirmCreatePlaylist() {
    const input = document.getElementById('pl-picker-create-input');
    const name  = input?.value?.trim();
    if (!name) { input?.focus(); return; }
    if (typeof App !== 'undefined') App.onCreateAndAddPlaylist(_plPickerPendingItem, name);
    hidePlaylistPicker();
  }

  function _renderPickerList(playlists) {
    const container = document.getElementById('pl-picker-list');
    if (!container) return;
    container.innerHTML = '';

    if (!playlists.length) {
      const empty = document.createElement('div');
      empty.className = 'pl-picker-empty';
      empty.textContent = t('no_results');
      container.appendChild(empty);
      return;
    }

    playlists.forEach(pl => {
      const row = document.createElement('div');
      row.className = 'pl-picker-item';
      row.textContent = pl.name;
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof App !== 'undefined') App.onAddToPlaylist(_plPickerPendingItem, pl.id);
        hidePlaylistPicker();
      });
      container.appendChild(row);
    });
  }

  /**
   * Show the playlist picker panel near the triggering event.
   * @param {MouseEvent} e
   * @param {DriveItem} item — the song/folder to add
   * @param {Object[]}  playlists — from DB.getPlaylists()
   */
  // ── Playlist picker: visualViewport listener (mobile keyboard tracking) ──
  let _plPickerVvListener = null;

  /**
   * Position the picker vertically at the center of the current visual viewport.
   * Called on open and on every visualViewport resize (keyboard open/close).
   */
  function _plPickerCenterMobile() {
    const picker = document.getElementById('playlist-picker');
    if (!picker) return;
    const vv     = window.visualViewport;
    const vvTop  = vv ? vv.offsetTop  : 0;
    const vvH    = vv ? vv.height     : window.innerHeight;
    const ph     = picker.offsetHeight || Math.min(400, window.innerHeight * 0.56);
    // Place center of picker at center of visual viewport; clamp so it doesn't go off-screen
    const top    = vvTop + Math.max(16, (vvH - ph) / 2);
    picker.style.top = `${top}px`;
  }

  function showPlaylistPicker(e, item, playlists) {
    _initPlaylistPicker();

    _plPickerPendingItem  = item;
    _plPickerAllPlaylists = playlists;

    const picker = document.getElementById('playlist-picker');
    if (!picker) return;

    // Reset state
    const searchInput  = document.getElementById('pl-picker-input');
    const createRow    = document.getElementById('pl-picker-create');
    const createInput  = document.getElementById('pl-picker-create-input');
    const newRow       = document.getElementById('pl-picker-new');
    if (searchInput)  searchInput.value = '';
    if (createRow)    createRow.classList.remove('visible');
    if (createInput)  createInput.value = '';
    if (newRow)       newRow.style.display = '';
    const plClearBtn = document.getElementById('btn-pl-picker-clear');
    if (plClearBtn)   plClearBtn.style.display = 'none';

    _renderPickerList(playlists);

    const isMobile = window.innerWidth <= 767;

    if (isMobile) {
      // ── Mobile: center horizontally (CSS handles left:50%+translateX),
      //    center vertically via visualViewport so it rises with the keyboard.
      picker.classList.add('visible');
      // Wait one frame so offsetHeight is valid after display:flex
      requestAnimationFrame(() => {
        _plPickerCenterMobile();
        // Track keyboard open/close
        if (window.visualViewport && !_plPickerVvListener) {
          _plPickerVvListener = () => _plPickerCenterMobile();
          window.visualViewport.addEventListener('resize', _plPickerVvListener);
        }
      });
    } else {
      // ── Desktop: position near the click point, keep inside viewport
      const margin = 10;
      const pw = 280;
      const ph = Math.min(460, 110 + playlists.length * 42);
      let x = e.clientX || 0;
      let y = e.clientY || 0;
      if (x + pw + margin > window.innerWidth)  x = window.innerWidth  - pw - margin;
      if (y + ph + margin > window.innerHeight) y = window.innerHeight - ph - margin;
      x = Math.max(margin, x);
      y = Math.max(margin, y);
      picker.style.left = `${x}px`;
      picker.style.top  = `${y}px`;
      picker.classList.add('visible');
    }

    requestAnimationFrame(() => searchInput?.focus());

    // Dismiss on outside click
    setTimeout(() => {
      document.addEventListener('click', _onPickerOutsideClick);
    }, 0);
  }

  function _onPickerOutsideClick(e) {
    const picker = document.getElementById('playlist-picker');
    if (!picker?.contains(e.target)) {
      hidePlaylistPicker();
    }
  }

  function hidePlaylistPicker() {
    document.getElementById('playlist-picker')?.classList.remove('visible');
    document.removeEventListener('click', _onPickerOutsideClick);
    // Clean up visualViewport listener
    if (_plPickerVvListener && window.visualViewport) {
      window.visualViewport.removeEventListener('resize', _plPickerVvListener);
      _plPickerVvListener = null;
    }
  }

  /**
   * v3.5.663: "Reproducir a continuación" / "Reproducir al final" can't be
   * honored while a radio station is playing (no queue concept for a live
   * stream — see also the Speed/EQ guard in app.js, same idea). Instead of
   * silently doing nothing, show an explanatory toast and let the caller
   * bail out. Returns true when blocked.
   */
  function _blockQueueDuringRadio() {
    if (!Player.getCurrentTrack()?.isRadio) return false;
    showToast(t('toast_radio_no_queue'));
    return true;
  }

  function _addCtxItem(menu, icon, label, onClick, extraClass = '') {
    const item = document.createElement('div');
    item.className = extraClass ? `ctx-item ${extraClass}` : 'ctx-item';
    item.innerHTML = `${icon}<span>${label}</span>`;
    item.addEventListener('click', onClick);
    menu.appendChild(item);
  }

  function _addCtxDivider(menu) {
    const div = document.createElement('div');
    div.className = 'ctx-divider';
    menu.appendChild(div);
  }

  /**
   * Show a small dropdown near a trigger button (for lib detail entity ⋮ menus).
   * @param {HTMLElement} triggerBtn
   * @param {Array<{icon:string, label:string, action:fn}|{divider:true}>} items
   */
  function _showDetailDropdown(triggerBtn, items) {
    document.querySelector('.lib-detail-dropdown')?.remove();

    const menu = document.createElement('div');
    menu.className = 'lib-detail-dropdown';
    menu.style.visibility = 'hidden'; // hide until positioned to avoid top-left flash

    for (const it of items) {
      if (it.divider) { _addCtxDivider(menu); continue; }
      _addCtxItem(menu, it.icon || '', it.label, e => {
        menu.remove();
        it.action(e);
      });
    }

    document.body.appendChild(menu);

    // Anchor the menu's right edge to the button's right edge using CSS `right`
    // (viewport distance = vw - rect.right). This avoids any dependency on
    // menu.offsetWidth, which varies with text length on desktop and caused a
    // ~110px leftward shift when mw was larger than the 190px fallback.
    requestAnimationFrame(() => {
      const rect        = triggerBtn.getBoundingClientRect();
      const vw          = window.innerWidth;
      const vh          = window.innerHeight;
      const mh          = menu.offsetHeight || 200;
      const rightOffset = Math.max(8, vw - rect.right + 70);
      let y             = rect.bottom + 4;
      y = Math.min(y, vh - mh - 8);
      menu.style.left       = 'auto';
      menu.style.right      = `${rightOffset}px`;
      menu.style.top        = `${y}px`;
      menu.style.visibility = ''; // show only after correct position is set
    });

    // Dismiss on outside click or intentional user scroll.
    // v3.5.641 (audit B4): 'scroll' en capture también dispara con scrolls
    // PROGRAMÁTICOS (el render diferencial del Home restaura scrollLeft de
    // sus secciones) — cerraba el menú solo. Mismo fix que el context menu
    // genérico en v3.5.522: 'wheel'/'touchmove' detectan scroll real del
    // usuario sin falsos positivos.
    setTimeout(() => {
      const _dismiss = () => menu.remove();
      document.addEventListener('click',      _dismiss, { once: true, capture: true });
      document.addEventListener('wheel',      _dismiss, { once: true, capture: true, passive: true });
      document.addEventListener('touchmove',  _dismiss, { once: true, capture: true, passive: true });
    }, 0);
  }

  /* ── Language ────────────────────────────────────────────── */

  function setLanguage(lang) {
    _currentLang = lang === 'en' ? 'en' : 'es';
    _updateStaticStrings();
  }

  function getLanguage() { return _currentLang; }

  function _updateStaticStrings() {
    // Update all elements with data-i18n attribute (textContent)
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const key = el.dataset.i18n;
      const val = t(key);
      if (val) el.textContent = val;
    });

    // Update elements with data-i18n-placeholder attribute (placeholder)
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      const key = el.dataset.i18nPlaceholder;
      const val = t(key);
      if (val) el.placeholder = val;
    });

    // Update elements with data-i18n-label attribute (button label text child)
    // Used for buttons that contain an SVG + text span
    document.querySelectorAll('[data-i18n-label]').forEach(el => {
      const key = el.dataset.i18nLabel;
      const val = t(key);
      if (!val) return;
      // Find the last text node or a span inside the button
      const span = el.querySelector('span');
      if (span) { span.textContent = val; return; }
      // Fallback: set textContent of last child text node
      for (let i = el.childNodes.length - 1; i >= 0; i--) {
        const n = el.childNodes[i];
        if (n.nodeType === Node.TEXT_NODE && n.textContent.trim()) {
          n.textContent = ' ' + val;
          return;
        }
      }
    });

    // Specific non-data-i18n elements that still need updating
    // Search placeholder
    const searchInput = document.getElementById('search-input');
    if (searchInput) searchInput.placeholder = t('search_placeholder');

    // Playlist picker placeholders
    const plPickerInput = document.getElementById('pl-picker-input');
    if (plPickerInput) plPickerInput.placeholder = t('pl_picker_search');
    const plPickerCreate = document.getElementById('pl-picker-create-input');
    if (plPickerCreate) plPickerCreate.placeholder = t('pl_picker_name');

    // Queue panel title (only the queue view header, not the lyrics header)
    const queueHeaderTitle = document.querySelector('#pexp-queue-view .queue-header-title');
    if (queueHeaderTitle) queueHeaderTitle.textContent = t('queue_title');

    // Library sidebar static items
    const libFavName = document.querySelector('#lib-fav-item .lib-sidebar-name');
    if (libFavName) libFavName.textContent = t('lib_favorites');
    const libNewPlName = document.querySelector('#btn-new-playlist .lib-sidebar-name');
    if (libNewPlName) libNewPlName.textContent = t('lib_new_playlist');
    const plPickerNewSpan = document.querySelector('#pl-picker-new span');
    if (plPickerNewSpan) plPickerNewSpan.textContent = t('lib_new_playlist');

    // Browse back button
    const browseBackSpan = document.querySelector('#btn-browse-back span');
    if (browseBackSpan) browseBackSpan.textContent = t('browse_back');

    // Token banner
    const tokenBannerSpan = document.querySelector('#token-banner > span');
    if (tokenBannerSpan) tokenBannerSpan.textContent = t('session_expiring');
    const tokenBannerBtn = document.getElementById('btn-renew-token');
    if (tokenBannerBtn) tokenBannerBtn.textContent = t('renew');

    // Player expanded top bar title
    const pexpTopTitle = document.querySelector('.pexp-topbar-title');
    if (pexpTopTitle) pexpTopTitle.textContent = t('queue_now_playing');

    // Queue in player action bar
    const pexpQueueSpan = document.querySelector('#btn-pexp-queue span');
    if (pexpQueueSpan) pexpQueueSpan.textContent = t('player_queue');

    // Speed and Timer buttons
    const pexpSpeedSpan = document.querySelector('#btn-pexp-speed span');
    if (pexpSpeedSpan) pexpSpeedSpan.textContent = t('player_speed');
    const pexpTimerSpan = document.querySelector('#btn-pexp-timer span');
    if (pexpTimerSpan) pexpTimerSpan.textContent = t('player_timer');
    const pexpLyricsSpan = document.querySelector('#btn-pexp-lyrics span');
    if (pexpLyricsSpan) pexpLyricsSpan.textContent = t('player_lyrics');

    // Mini-player queue button (desktop label)
    const miniQueueLabel = document.querySelector('#btn-mini-queue span');
    if (miniQueueLabel) miniQueueLabel.textContent = t('queue_title');
  }

  /* ── Icons (inline SVG) ──────────────────────────────────── */
  // All icons use currentColor and are sized via width/height attrs.

  function iconPlay(size = 18) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
  }

  function iconPause(size = 18) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>`;
  }

  function iconPrev(size = 18) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>`;
  }

  function iconNext(size = 18) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M16 6h2v12h-2zM6 6v12l8.5-6z"/></svg>`;
  }

  function iconFolder(size = 22) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;
  }

  function iconMusicNote(size = 20) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z"/></svg>`;
  }

  function iconChevronRight(size = 16) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>`;
  }

  function iconDots(size = 16) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>`;
  }

  function iconStar(size = 16) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
  }

  function iconPin(size = 16) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/></svg>`;
  }

  function iconPlus(size = 16) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>`;
  }

  function iconTrash(size = 16) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>`;
  }

  function iconHome(size = 22) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg>`;
  }

  function iconSearch(size = 22) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>`;
  }

  function iconLibrary(size = 22) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M4 6h2v12H4zm3 0h2v12H7zm3 0h12v2H10V6zm0 4h12v2H10v-2zm0 4h12v2H10v-2z"/></svg>`;
  }

  function iconSettings(size = 22) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M19.14 12.94c.04-.3.06-.61.06-.94s-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96a7.02 7.02 0 0 0-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84a.484.484 0 0 0-.47.41l-.36 2.54a7.024 7.024 0 0 0-1.62.94l-2.39-.96a.479.479 0 0 0-.59.22L2.74 8.87a.479.479 0 0 0 .12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.27.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54a7.024 7.024 0 0 0 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.49.49 0 0 0-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/></svg>`;
  }

  function iconRadio(size = 16) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M3.24 6.15C2.51 6.43 2 7.17 2 8v12c0 1.1.89 2 2 2h16c1.11 0 2-.9 2-2V8c0-1.11-.89-2-2-2H6.3l8.26-3.34L13.65 1 3.24 6.15zM13 18c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>`;
  }

  function iconGoogle(size = 18) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>`;
  }

  /* ── Queue panel ─────────────────────────────────────────── */

  /**
   * Toggle the queue panel on/off within #player-expanded.
   * @param {boolean} open
   */
  function showQueuePanel(open) {
    const el = document.getElementById('player-expanded');
    if (!el) return;

    if (open) {
      el.classList.remove('hiding-queue');
      el.classList.add('showing-queue');
      el.classList.remove('showing-lyrics');           // mutual exclusion
      if (!_isDesktop()) document.body.classList.add('queue-open');
    } else {
      // Animated exit: keep queue visible while slideOutRight plays, then remove class
      el.classList.add('hiding-queue');
      const queueView = el.querySelector('.pexp-queue-view');
      const finish = () => {
        el.classList.remove('showing-queue', 'hiding-queue');
        if (!_isDesktop()) document.body.classList.remove('queue-open');
      };
      if (queueView) {
        queueView.addEventListener('animationend', finish, { once: true });
      }
      setTimeout(finish, 350); // fallback if animationend doesn't fire
    }
  }

  function isQueuePanelVisible() {
    return document.getElementById('player-expanded')?.classList.contains('showing-queue') ?? false;
  }

  /**
   * Render the queue list into #queue-list.
   * Groups into "Reproduciendo ahora" (current) and "A continuación" (rest).
   * @param {DriveItem[]} queue
   * @param {number}      currentIndex
   */
  function renderQueuePanel(queue, currentIndex, { preserveScroll = false } = {}) {
    const list      = document.getElementById('queue-list');
    const countEl   = document.getElementById('queue-count');
    if (!list) return;

    const savedScroll = preserveScroll ? list.scrollTop : null;

    list.innerHTML = '';

    if (queue.length === 0 || !queue[currentIndex]) {
      list.innerHTML = `<div class="empty-state" style="padding:32px 16px;text-align:center;color:var(--text-disabled)">${t('queue_empty')}</div>`;
      if (countEl) countEl.textContent = '';
      return;
    }

    const after = queue.length - currentIndex - 1;
    if (countEl) countEl.textContent = after > 0 ? `${after} ${t('songs').toLowerCase()}` : '';

    // ── Section: Anteriores (ya reproducidas) ─────────────────
    const before = queue.slice(0, currentIndex);
    if (before.length > 0) {
      const prevLabel = document.createElement('div');
      prevLabel.className = 'queue-section-label';
      prevLabel.textContent = t('queue_previous');
      list.appendChild(prevLabel);

      before.forEach((item, i) => {
        const el = _buildQueueItem(item, i, false);
        el.classList.add('queue-item-played');
        list.appendChild(el);
      });
    }

    // ── Section: Reproduciendo ahora ─────────────────────────
    const nowLabel = document.createElement('div');
    nowLabel.className = 'queue-section-label';
    nowLabel.textContent = t('queue_now_playing');
    list.appendChild(nowLabel);

    list.appendChild(_buildQueueItem(queue[currentIndex], currentIndex, true));

    // ── Section: A continuación ───────────────────────────────
    const upcoming = queue.slice(currentIndex + 1);
    if (upcoming.length > 0) {
      const nextLabel = document.createElement('div');
      nextLabel.className = 'queue-section-label';
      nextLabel.textContent = t('queue_upcoming');
      list.appendChild(nextLabel);

      upcoming.forEach((item, i) => {
        list.appendChild(_buildQueueItem(item, currentIndex + 1 + i, false));
      });
    }

    if (savedScroll !== null) {
      // Preserve scroll position (e.g. after removing an item)
      list.scrollTop = savedScroll;
    } else {
      // Scroll the now-playing item into view (on panel open or track change)
      const activeEl = list.querySelector('.queue-item.active');
      if (activeEl) activeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function _buildQueueItem(item, queueIndex, isActive) {
    const el = document.createElement('div');
    el.className = 'queue-item' + (isActive ? ' active' : '');
    el.dataset.queueIndex = queueIndex;
    el.dataset.id = item.id; // needed for async cover injection

    const meta = (typeof Meta !== 'undefined') ? Meta.getCached(item.id) : null;
    const title  = meta?.title  || item.displayName || item.name;
    const artist = meta?.artist || item.artist       || '';
    // blob: del item filtrado salvo que venga del cache vivo (fix A3): la cola
    // restaurada de IDB podía traer object URLs muertos de la sesión anterior.
    const _itemThumb = (item.thumbnailUrl && !item.thumbnailUrl.startsWith('blob:'))
      ? item.thumbnailUrl : '';
    const cover  = meta?.coverUrl || _itemThumb || '';
    const _qDurSec = item.durationSec > 0 ? item.durationSec : (item.durationMs > 0 ? item.durationMs / 1000 : 0);
    const _qDur    = _qDurSec > 0 ? formatTime(Math.round(_qDurSec)) : '';

    const thumbHtml = cover
      ? `<img src="${escHtml(cover)}" alt="">`
      : `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z"/></svg>`;

    el.innerHTML = `
      <span class="queue-item-num">${isActive ? '' : queueIndex}</span>
      <div class="queue-item-thumb">
        ${thumbHtml}
        ${_sdChipHtml(item)}
      </div>
      <div class="queue-item-info">
        <div class="queue-item-title">${escHtml(title)}</div>
        ${artist ? `<div class="queue-item-artist">${escHtml(artist)}</div>` : ''}
      </div>
      ${_qDur ? `<span class="queue-item-dur">${escHtml(_qDur)}</span>` : ''}
      ${isActive ? '' : `
        <button class="queue-remove-btn" aria-label="Quitar de la cola" data-queue-index="${queueIndex}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
        </button>
      `}
    `;

    if (!isActive) {
      // Click on row → jump to this track
      el.addEventListener('click', (e) => {
        if (e.target.closest('.queue-remove-btn')) return;
        if (typeof App !== 'undefined') App.onQueueItemClick(queueIndex);
      });

      // Remove button
      el.querySelector('.queue-remove-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof App !== 'undefined') App.onQueueItemRemove(queueIndex);
      });
    }

    return el;
  }

  /* ── Library — Starred Songs (Canciones) ────────────────── */

  /**
   * Render starred songs into the Canciones tab.
   * @param {Object[]} songs - array of { id, name, displayName, artist, albumName, size, thumbnailUrl }
   */
  function renderStarredSongs(songs) {
    const container = document.getElementById('lib-detail-content');
    if (!container) return;
    container.innerHTML = '';

    if (songs.length === 0) {
      const [line1, line2] = t('lib_no_favorites').split('\n');
      container.innerHTML = `
        <div class="empty-state">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
          <p>${line1}${line2 ? `<br>${line2}` : ''}</p>
        </div>`;
      return;
    }

    // Top-list style (same aesthetic as Más reproducidas)
    const list = document.createElement('div');
    list.className = 'top-list';

    songs.forEach((song, i) => {
      const row = document.createElement('div');
      row.className = 'top-list-item';
      row.dataset.id = song.id;
      row.dataset.searchKey = norm((song.displayName || song.name || '') + ' ' + (song.artist || ''));

      const _artist = song.artist || '';
      const _album  = song.albumName || song.album || '';
      const _sub    = [_artist, _album].filter(Boolean).join(' — ');
      const _favDurSec = song.durationSec > 0 ? song.durationSec : (song.durationMs > 0 ? song.durationMs / 1000 : 0);
      const _favDurStr = _favDurSec > 0 ? formatTime(Math.round(_favDurSec)) : '';

      row.innerHTML = `
        <div class="top-list-rank">${i + 1}</div>
        <div class="top-list-thumb">
          <div style="display:flex;align-items:center;justify-content:center;color:var(--text-disabled)">${iconMusicNote(22)}</div>
          ${song.thumbnailUrl ? `<img src="${escHtml(song.thumbnailUrl)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
          <div class="eq-bars"><div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div></div>
        </div>
        <div class="top-list-info">
          <div class="top-list-title">${escHtml(song.displayName || song.name || '')}</div>
          ${_sub ? `<div class="top-list-artist">${escHtml(_sub)}</div>` : ''}
        </div>
        ${_favDurStr ? `<span class="top-list-dur">${escHtml(_favDurStr)}</span>` : '<span class="top-list-dur"></span>'}
        <button class="lib-star-btn active" aria-label="Quitar de favoritas" style="margin-right:4px;color:var(--accent);background:none;border:none;cursor:pointer;display:flex;align-items:center;flex-shrink:0">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
        </button>
        <button class="btn-more" aria-label="Más opciones">${iconDots()}</button>
      `;

      row.querySelector('.lib-star-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof App !== 'undefined') App.onToggleStar(song);
        row.remove();
        // Re-number remaining rows
        list.querySelectorAll('.top-list-rank').forEach((el, idx) => { el.textContent = idx + 1; });
      });

      row.querySelector('.btn-more').addEventListener('click', (e) => {
        e.stopPropagation();
        showContextMenu(e, 'song', song);
      });

      row.addEventListener('click', (e) => {
        if (e.target.closest('.btn-more') || e.target.closest('.lib-star-btn')) return;
        if (typeof App !== 'undefined') App.onSongClick(song);
      });

      if (typeof App !== 'undefined') App._cacheItem?.(song);
      list.appendChild(row);
    });

    container.appendChild(list);
  }

  /* ── Library — Playlist detail (right pane) ─────────────── */

  /**
   * Render songs for a selected playlist into #lib-detail-content.
   * @param {Object[]} songs  - array of metadata objects with .id
   * @param {string}   name   - playlist name for the header
   */
  function renderPlaylistDetail(songs, name, pl = null) {
    // Two-col mode: populate right pane. Mobile/fallback: use full content area.
    const detailPane = document.getElementById('lib-pl-detail-pane');
    const twoCol     = document.getElementById('lib-pl-two-col');
    const container  = detailPane || document.getElementById('lib-detail-content');
    if (!container) return;
    container.innerHTML = '';

    // Mark selected playlist active in the left pane
    if (detailPane) {
      document.querySelectorAll('#lib-pl-list-pane .lib-pl-item').forEach(el => {
        el.classList.toggle('active', el.dataset.plName === name);
      });
    }

    // Mobile slide: save list pane scroll, then trigger CSS transition
    const listPane         = document.getElementById('lib-pl-list-pane');
    const _savedListScroll = listPane ? listPane.scrollTop : 0;
    if (twoCol)     twoCol.classList.add('detail-open');
    if (detailPane) detailPane.classList.add('open');
    // Scroll detail pane to top when opening
    if (detailPane) requestAnimationFrame(() => { detailPane.scrollTop = 0; });

    // Back button — hidden on desktop via CSS (.lib-pl-back), shown on mobile
    const backRow = document.createElement('div');
    backRow.className = 'lib-back-header lib-pl-back';
    backRow.innerHTML = `
      <button class="lib-back-btn">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>
        Playlists
      </button>`;
    backRow.querySelector('.lib-back-btn').addEventListener('click', () => {
      if (twoCol) {
        // Mobile two-col: toggle back to list pane
        twoCol.classList.remove('detail-open');
        detailPane?.classList.remove('open');
        document.querySelectorAll('#lib-pl-list-pane .lib-pl-item').forEach(el => el.classList.remove('active'));
        // Restore list pane scroll position after slide-back
        if (listPane) requestAnimationFrame(() => { listPane.scrollTop = _savedListScroll; });
        // Clear last-detail so returning from another tab shows the list, not the detail
        if (typeof App !== 'undefined') App._libClearLastPlaylistDetail?.();
      } else {
        if (typeof App !== 'undefined') App._libGoBack?.('playlists');
      }
    });
    // Sticky wrapper: back button + playlist header move together on mobile
    const stickyWrap = document.createElement('div');
    stickyWrap.className = 'lib-pl-sticky-hdr';
    stickyWrap.appendChild(backRow);

    // Header
    const header = document.createElement('div');
    header.className = 'lib-detail-header';
    const isYT   = !!pl?.isYouTube;
    const plIcon = isYT
      ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="#FF0000"><path d="M21.8 8s-.2-1.4-.8-2c-.8-.8-1.6-.8-2-.9C16.8 5 12 5 12 5s-4.8 0-7 .1c-.4.1-1.2.1-2 .9-.6.6-.8 2-.8 2S2 9.6 2 11.2v1.5c0 1.6.2 3.2.2 3.2s.2 1.4.8 2c.8.8 1.8.8 2.2.8C6.6 19 12 19 12 19s4.8 0 7-.2c.4-.1 1.2-.1 2-.9.6-.6.8-2 .8-2s.2-1.6.2-3.2v-1.5C22 9.6 21.8 8 21.8 8zM10 14.5v-5l5.5 2.5-5.5 2.5z"/></svg>`
      : `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 16h8v-2H3v2zm13-4v8l5-4-5-4z"/></svg>`;
    header.innerHTML = `${plIcon} ${escHtml(name)} <span class="lib-detail-count">${songs.length}</span>`;

    // "Reproducir" play-all button — only shown when playlist is non-empty
    if (songs.length > 0) {
      const playBtn = document.createElement('button');
      playBtn.className = 'pl-detail-play-btn';
      playBtn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg> <span>${t('ctx_play')}</span>`;
      playBtn.addEventListener('click', () => {
        if (typeof App !== 'undefined') App.onPlaylistDetailPlay(songs);
      });
      header.appendChild(playBtn);
    }


    stickyWrap.appendChild(header);
    container.appendChild(stickyWrap);

    if (songs.length === 0) {
      const [line1, line2] = t('lib_playlist_empty').split('\n');
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = `<p>${line1}${line2 ? `<br>${line2}` : ''}</p>`;
      container.appendChild(empty);
      return;
    }

    songs.forEach(song => {
      const row = document.createElement('div');
      row.className = 'song-row lib-song-row';
      row.dataset.id = song.id;

      const _ext    = (song.name || '').split('.').pop().toUpperCase();
      const _size   = song.size ? formatBytes(parseInt(song.size, 10)) : '';
      const _durSec = song.durationSec > 0 ? song.durationSec : (song.durationMs > 0 ? song.durationMs / 1000 : 0);
      const _dur    = _durSec > 0 ? formatTime(Math.round(_durSec)) : '';
      const _artist = song.artist || '';
      const _album  = song.albumName || '';
      const _artistAlbum = [_artist, _album].filter(Boolean).join(' · ');
      const _sub    = _artistAlbum || [_size, _ext].filter(Boolean).join(' · ');

      row.innerHTML = `
        <div class="song-thumb">
          <div class="thumb-placeholder">${iconMusicNote(20)}</div>
          ${song.thumbnailUrl ? `<img src="${escHtml(song.thumbnailUrl)}" alt="" onerror="this.style.display='none'">` : ''}
          ${_sdChipHtml(song)}
          <div class="eq-bars">
            <div class="eq-bar"></div>
            <div class="eq-bar"></div>
            <div class="eq-bar"></div>
            <div class="eq-bar"></div>
          </div>
        </div>
        <div class="song-row-info">
          <div class="song-row-title">${escHtml(song.displayName || song.name || song.id)}</div>
          <div class="song-row-fileinfo">
            <span class="song-row-fileinfo-left">${escHtml(_sub)}</span>${_dur ? `<span class="song-row-fileinfo-dur">${escHtml(_dur)}</span>` : ''}
          </div>
        </div>
        <button class="btn-more" aria-label="Más opciones">${iconDots()}</button>
      `;

      row.querySelector('.btn-more').addEventListener('click', e => {
        e.stopPropagation();
        showContextMenu(e, 'song', song);
      });

      row.addEventListener('click', e => {
        if (e.target.closest('.btn-more')) return;
        // v3.5.512: pasar la playlist completa como contexto — el queue se carga
        // con TODOS los items de la playlist (misma conducta que una colección)
        // y radio agrega +25 por artista variado después, en vez de que radio
        // llenara la cola con 25 del mismo artista desde una sola canción.
        if (typeof App !== 'undefined') App.onSongClick(song, songs);
      });

      if (typeof App !== 'undefined') App._cacheItem?.(song);
      container.appendChild(row);
    });
  }

  /* ── Library — Artistas ──────────────────────────────────── */

  /**
   * Render artists into the Artistas tab.
   * @param {Object[]} artists - array of { id, name, songCount }
   */
  function renderArtists(artists) {
    const container = document.getElementById('lib-detail-content');
    if (!container) return;
    container.innerHTML = '';

    if (artists.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
          <p>${t('lib_no_artists')}</p>
        </div>`;
      return;
    }

    const AVATAR_COLORS = [
      { bg: '#1A1635', fg: '#7A6FE0' }, { bg: '#0D2A1E', fg: '#3ECF7A' },
      { bg: '#2A150D', fg: '#E07755' }, { bg: '#1A1220', fg: '#C47ABF' },
      { bg: '#0D1F35', fg: '#4A88F5' }, { bg: '#1A2A10', fg: '#7FC45B' },
      { bg: '#2A1A10', fg: '#E0A055' },
    ];

    const grid = document.createElement('div');
    grid.className = 'lib-artist-grid';

    artists.forEach(artist => {
      const card = document.createElement('div');
      card.className = 'lib-artist-card';
      card.dataset.searchKey = norm(artist.name || '');

      const hash   = [...(artist.name || '')].reduce((a, c) => a + c.charCodeAt(0), 0);
      const colors = AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];

      const parts    = (artist.name || '').trim().split(/\s+/);
      const initials = parts.length >= 2
        ? (parts[0][0] + parts[1][0]).toUpperCase()
        : (artist.name || '?').substring(0, 2).toUpperCase();

      const albumLabel = artist.albumCount === 1
        ? '1 álbum'
        : `${artist.albumCount} álbumes`;

      const artistKey = norm(artist.name || '');

      // Avatar: photo if available, else coloured initials
      const avatarStyle = artist.imageUrl
        ? ''
        : `background:${colors.bg};color:${colors.fg}`;
      const avatarInner = artist.imageUrl
        ? `<img src="${escHtml(artist.imageUrl)}" alt="" loading="lazy">`
        : initials;

      card.innerHTML = `
        <div class="lib-artist-avatar-wrap">
          <div class="lib-artist-avatar" style="${avatarStyle}" data-artist-key="${escHtml(artistKey)}">
            ${avatarInner}
          </div>
          <button class="artist-radio-btn" title="Radio artista" aria-label="Radio artista">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M3.24 6.15C2.51 6.43 2 7.17 2 8v12c0 1.1.89 2 2 2h16c1.11 0 2-.9 2-2V8c0-1.11-.89-2-2-2H6.3l8.26-3.34L13.65 1 3.24 6.15zM13 18c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>
          </button>
        </div>
        <div class="lib-artist-name">${escHtml(artist.name)}</div>
        <div class="lib-artist-sub">${albumLabel}</div>
      `;

      card.querySelector('.artist-radio-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof App !== 'undefined') App.onArtistRadio?.({ artist: artist.name });
      });

      card.addEventListener('click', () => {
        if (typeof App !== 'undefined') App.onArtistClick?.(artist);
      });

      grid.appendChild(card);
    });

    container.appendChild(grid);
  }

  /**
   * Append a batch of artist cards to the existing .lib-artist-grid.
   * Called by the pagination system when the user scrolls near the bottom.
   * @param {Object[]} artists
   */
  function appendArtists(artists) {
    const grid = document.querySelector('#lib-detail-content .lib-artist-grid');
    if (!grid || !artists.length) return;

    const AVATAR_COLORS = [
      { bg: '#1A1635', fg: '#7A6FE0' }, { bg: '#0D2A1E', fg: '#3ECF7A' },
      { bg: '#2A150D', fg: '#E07755' }, { bg: '#1A1220', fg: '#C47ABF' },
      { bg: '#0D1F35', fg: '#4A88F5' }, { bg: '#1A2A10', fg: '#7FC45B' },
      { bg: '#2A1A10', fg: '#E0A055' },
    ];

    artists.forEach(artist => {
      const card = document.createElement('div');
      card.className = 'lib-artist-card';
      card.dataset.searchKey = norm(artist.name || '');

      const hash   = [...(artist.name || '')].reduce((a, c) => a + c.charCodeAt(0), 0);
      const colors = AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
      const parts    = (artist.name || '').trim().split(/\s+/);
      const initials = parts.length >= 2
        ? (parts[0][0] + parts[1][0]).toUpperCase()
        : (artist.name || '?').substring(0, 2).toUpperCase();
      const albumLabel = artist.albumCount === 1 ? '1 álbum' : `${artist.albumCount} álbumes`;
      const artistKey  = norm(artist.name || '');
      const avatarStyle = artist.imageUrl ? '' : `background:${colors.bg};color:${colors.fg}`;
      const avatarInner = artist.imageUrl ? `<img src="${escHtml(artist.imageUrl)}" alt="" loading="lazy">` : initials;

      card.innerHTML = `
        <div class="lib-artist-avatar-wrap">
          <div class="lib-artist-avatar" style="${avatarStyle}" data-artist-key="${escHtml(artistKey)}">
            ${avatarInner}
          </div>
          <button class="artist-radio-btn" title="Radio artista" aria-label="Radio artista">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M3.24 6.15C2.51 6.43 2 7.17 2 8v12c0 1.1.89 2 2 2h16c1.11 0 2-.9 2-2V8c0-1.11-.89-2-2-2H6.3l8.26-3.34L13.65 1 3.24 6.15zM13 18c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>
          </button>
        </div>
        <div class="lib-artist-name">${escHtml(artist.name)}</div>
        <div class="lib-artist-sub">${albumLabel}</div>
      `;
      card.querySelector('.artist-radio-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof App !== 'undefined') App.onArtistRadio?.({ artist: artist.name });
      });
      card.addEventListener('click', () => {
        if (typeof App !== 'undefined') App.onArtistClick?.(artist);
      });
      grid.appendChild(card);
    });
  }

  /**
   * Render artist detail: back button + artist info + their albums grid.
   * @param {Object}   artist       - { name, albumCount }
   * @param {Object[]} albums       - [{ name, songCount, coverUrls[] }]
   */

  /**
   * Inject a blurred cover background into a .lib-detail-entity element.
   * No-op if coverUrl is falsy, 'id3', or 'none'.
   */
  function _injectEntityBg(entity, coverUrl) {
    if (!coverUrl || coverUrl === 'id3' || coverUrl === 'none') return;
    const bg = document.createElement('div');
    bg.className = 'entity-bg-blur';
    bg.style.backgroundImage = `url(${JSON.stringify(coverUrl)})`;
    entity.prepend(bg);
  }

  function renderLibraryArtistDetail(artist, albums) {
    const container = document.getElementById('lib-detail-content');
    if (!container) return;
    container.innerHTML = '';

    // Back button
    const backRow = document.createElement('div');
    backRow.className = 'lib-back-header';
    backRow.innerHTML = `
      <button class="lib-back-btn">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>
        Artistas
      </button>`;
    backRow.querySelector('.lib-back-btn').addEventListener('click', () => {
      if (typeof App !== 'undefined') App._libGoBack('artists');
    });
    container.appendChild(backRow);

    // Artist identity row
    const AVATAR_COLORS = [
      { bg: '#1A1635', fg: '#7A6FE0' }, { bg: '#0D2A1E', fg: '#3ECF7A' },
      { bg: '#2A150D', fg: '#E07755' }, { bg: '#1A1220', fg: '#C47ABF' },
      { bg: '#0D1F35', fg: '#4A88F5' }, { bg: '#1A2A10', fg: '#7FC45B' },
      { bg: '#2A1A10', fg: '#E0A055' },
    ];
    const hash   = [...(artist.name || '')].reduce((a, c) => a + c.charCodeAt(0), 0);
    const colors = AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
    const parts    = (artist.name || '').trim().split(/\s+/);
    const initials = parts.length >= 2
      ? (parts[0][0] + parts[1][0]).toUpperCase()
      : (artist.name || '?').substring(0, 2).toUpperCase();

    const avatarStyle = artist.imageUrl ? '' : `background:${colors.bg};color:${colors.fg};font-size:16px;font-weight:500`;
    const avatarInner = artist.imageUrl
      ? `<img src="${escHtml(artist.imageUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%">`
      : initials;

    const entity = document.createElement('div');
    entity.className = 'lib-detail-entity';
    entity.innerHTML = `
      <div class="lib-detail-entity-art circle" style="${avatarStyle}" style="position:relative">
        ${avatarInner}
        <button class="artist-radio-btn artist-radio-btn--detail" title="Radio artista" aria-label="Radio artista">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M3.24 6.15C2.51 6.43 2 7.17 2 8v12c0 1.1.89 2 2 2h16c1.11 0 2-.9 2-2V8c0-1.11-.89-2-2-2H6.3l8.26-3.34L13.65 1 3.24 6.15zM13 18c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>
        </button>
      </div>
      <div>
        <div class="lib-detail-entity-name">${escHtml(artist.name)}</div>
        <div class="lib-detail-entity-sub">${artist.albumCount} álbumes · ${artist.songCount} canciones</div>
      </div>`;
    entity.querySelector('.artist-radio-btn--detail').addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof App !== 'undefined') App.onArtistRadio?.({ artist: artist.name });
    });
    container.appendChild(entity);

    if (albums.length === 0) {
      container.innerHTML += `<div class="empty-state"><p>Sin álbumes registrados</p></div>`;
      return;
    }

    // Albums grid (home-card style)
    const grid = document.createElement('div');
    grid.className = 'lib-album-grid';

    albums.forEach(album => {
      grid.appendChild(_buildAlbumCard(album, artist));
    });

    container.appendChild(grid);
  }

  /**
   * Render album detail: back button + album info + song list (top-list style).
   * @param {Object}   album      - { name, artist, songCount, coverUrl }
   * @param {Object[]} songs      - array of song metadata
   * @param {string}   backTarget - 'albums' | 'artist'
   * @param {Object}   backArtist - artist object (only when backTarget='artist')
   */
  function renderLibraryAlbumDetail(album, songs, backTarget, backArtist) {
    const container = document.getElementById('lib-detail-content');
    if (!container) return;
    container.innerHTML = '';

    // Back button
    const backLabel = backTarget === 'artist' ? escHtml(backArtist?.name || 'Artista') : 'Álbumes';
    const backRow = document.createElement('div');
    backRow.className = 'lib-back-header';
    backRow.innerHTML = `
      <button class="lib-back-btn">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>
        ${backLabel}
      </button>
      <button class="lib-rescan-btn" title="Rescan con MusicBrainz" aria-label="Rescan con MusicBrainz">
        <svg class="lib-rescan-icon" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>
        <span>${t('rescan_btn')}</span>
      </button>
      <div class="dot-legend dot-legend--album-back">
        <span class="dot-legend-item album-detail-legend-rescan" style="display:${album.rescannedAt ? '' : 'none'}">
          <span class="dot-legend-dot" style="background:#4caf50"></span>
          <span class="dot-legend-label dot-legend-rescan">${t('lbl_rescanned')}</span>
        </span>
        <span class="dot-legend-item album-detail-legend-manual" style="display:${album.hasManual ? '' : 'none'}">
          <span class="dot-legend-dot" style="background:#4a90e2"></span>
          <span class="dot-legend-label dot-legend-manual">${t('lbl_manual_edit')}</span>
        </span>
      </div>`;
    backRow.querySelector('.lib-back-btn').addEventListener('click', () => {
      if (typeof App !== 'undefined') {
        if (backTarget === 'artist') App.onArtistClick?.(backArtist);
        else App._libGoBack('albums');
      }
    });
    const rescanBtn  = backRow.querySelector('.lib-rescan-btn');
    const rescanIcon = rescanBtn.querySelector('.lib-rescan-icon');
    const rescanSpan = rescanBtn.querySelector('span');
    const folderId   = songs.find(s => s.folderId)?.folderId || null;
    let _albumBtnRunning = false;
    rescanBtn.addEventListener('click', () => {
      if (typeof App === 'undefined') return;
      if (_albumBtnRunning) {
        // Stop the running rescan — keep scanning class until .finally() clears it
        App.stopAlbumRescan();
        if (rescanSpan) rescanSpan.textContent = t('rescan_stopping_btn');
        rescanBtn.disabled = true;
        return;
      }
      // Start rescan
      _albumBtnRunning = true;
      rescanBtn.disabled = false;
      rescanBtn.classList.add('scanning');
      if (rescanSpan) rescanSpan.textContent = t('rescan_stop_btn');
      rescanIcon.style.animation = 'spin 1s linear infinite';
      App.onAlbumRescan(songs, folderId).finally(() => {
        _albumBtnRunning = false;
        rescanBtn.disabled = false;
        rescanBtn.classList.remove('scanning');
        rescanIcon.style.animation = '';
        if (rescanSpan) rescanSpan.textContent = t('rescan_btn');
      });
    });
    container.appendChild(backRow);

    // Album identity row
    const ALBUM_COLORS = ['#1A1635','#0D2A1E','#0D1F35','#2A150D','#1A1220','#1A2A10','#2A1A10'];
    const hash   = [...(album.name || '')].reduce((a, c) => a + c.charCodeAt(0), 0);
    const albBg  = ALBUM_COLORS[Math.abs(hash) % ALBUM_COLORS.length];

    const _artistSvg = `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>`;
    const entity = document.createElement('div');
    entity.className = 'lib-detail-entity';
    entity.innerHTML = `
      <div class="lib-detail-entity-art" style="background:${albBg};color:var(--text-secondary)">
        ${album.coverUrl
          ? `<img src="${escHtml(album.coverUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)" onerror="this.style.display='none';this.nextElementSibling.style.display=''"><div style="display:none">${_artistSvg}</div>`
          : _artistSvg
        }
      </div>
      <div class="lib-detail-entity-info">
        ${(album.year || album.format) ? `<div class="lib-detail-entity-year">${[album.year ? `(${escHtml(album.year)})` : '', album.format ? `<span class="album-format-badge">${escHtml(album.format)}</span>` : ''].filter(Boolean).join(' ')}</div>` : ''}
        <div class="lib-detail-entity-name">${escHtml(album.name)}</div>
        <div class="lib-detail-entity-sub">${[album.artist, songs.length + ' canciones'].filter(Boolean).map(escHtml).join(' · ')}</div>
      </div>
      <button class="lib-detail-entity-more" title="Editar álbum" aria-label="Editar álbum">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
      </button>
      <button class="album-entity-close-btn" title="Cerrar" aria-label="Cerrar edición">✕</button>`;

    _injectEntityBg(entity, album.coverUrl);

    // ── Edit panel (initially hidden) ──
    const editPanel = document.createElement('div');
    editPanel.className = 'album-edit-panel'; // starts hidden (no .open class)
    editPanel.innerHTML = `
      <div class="album-edit-actions">
        <button class="album-edit-reset-id3-btn">${t('btn_reset_id3')}</button>
        <button class="album-edit-save-btn">${t('save_btn')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_artist')}</label>
        <input class="album-edit-input" data-field="artist" value="${escHtml(album.artist || '')}" placeholder="${t('lbl_artist')}">
        <button class="album-edit-apply-btn" data-apply="artist" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_album')}</label>
        <input class="album-edit-input" data-field="album" value="${escHtml(album.name || '')}" placeholder="${t('lbl_album')}">
        <button class="album-edit-apply-btn" data-apply="album" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_year')}</label>
        <input class="album-edit-input" data-field="year" value="${escHtml(album.year || '')}" placeholder="${t('lbl_year_ph')}" style="max-width:80px">
        <button class="album-edit-apply-btn" data-apply="year" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_cover_url')}</label>
        <input class="album-edit-input" data-field="coverUrl"
          value="${escHtml((album.coverUrl && !album.coverUrl.startsWith('blob:') && album.coverUrl !== 'id3') ? album.coverUrl : '')}"
          placeholder="${(album.coverUrl && (album.coverUrl.startsWith('blob:') || album.coverUrl === 'id3')) ? t('lbl_embedded_cover') : 'https://…'}">
        <button class="album-edit-apply-btn" data-apply="cover" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>
      <div class="album-edit-row album-edit-row--track-btn">
        <button class="album-edit-track-btn">${t('edit_tracks_btn')}</button>
      </div>`;

    // Opens/closes the edit panel — called from the dropdown "Edit" option
    const _toggleAlbumEditPanel = () => {
      const isOpen = editPanel.classList.toggle('open');
      entity.classList.toggle('album-editing', isOpen);
      if (isOpen) {
        // Sync inputs from the current entity header so enrichment-updated values
        // (artist, album name, year, cover) are always reflected when the panel opens.

        const nameEl = entity.querySelector('.lib-detail-entity-name');
        if (nameEl) editPanel.querySelector('[data-field="album"]').value = nameEl.textContent.trim();

        const subEl = entity.querySelector('.lib-detail-entity-sub');
        if (subEl) {
          const parts = subEl.textContent.split(' · ');
          const artistText = parts.length > 1 ? parts.slice(0, -1).join(' · ') : parts[0] || '';
          editPanel.querySelector('[data-field="artist"]').value = artistText.trim();
        }

        const yearEl = entity.querySelector('.lib-detail-entity-year');
        if (yearEl) {
          const yearMatch = yearEl.textContent.match(/\((\d{4})\)/);
          editPanel.querySelector('[data-field="year"]').value = yearMatch ? yearMatch[1] : '';
        }

        const artImg = entity.querySelector('.lib-detail-entity-art img');
        const artSrc = artImg ? (artImg.getAttribute('src') || '') : '';
        const isEmbedded = artSrc.startsWith('blob:') || artSrc === 'id3';
        const externalUrl = (artSrc && !isEmbedded) ? artSrc : '';
        const coverInput = editPanel.querySelector('[data-field="coverUrl"]');
        coverInput.value       = externalUrl;
        coverInput.placeholder = (artSrc && !externalUrl) ? t('lbl_embedded_cover') : 'https://…';

        _pendingApplyCoverToAll = false;
        const coverApplyBtn = editPanel.querySelector('[data-apply="cover"]');
        if (coverApplyBtn) {
          coverApplyBtn.textContent = t('lbl_apply_to_all');
          coverApplyBtn.classList.remove('album-edit-apply-btn--active');
          coverApplyBtn.disabled = false;
        }

        // No auto-focus — user chooses which field to edit first
      }
    };

    // Close button (✕ over the 3-dots): close the edit panel without saving
    entity.querySelector('.album-entity-close-btn').addEventListener('click', () => {
      editPanel.classList.remove('open');
      entity.classList.remove('album-editing');
    });

    // ⋮ button → action dropdown
    entity.querySelector('.lib-detail-entity-more').addEventListener('click', e => {
      e.stopPropagation();
      const _iPlay   = iconPlay(14);
      const _iScan   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9.5 6.5v3h-3v-3h3M11 5H5v6h6V5zm-1.5 9.5v3h-3v-3h3M11 13H5v6h6v-6zm6.5-6.5v3h-3v-3h3M19 5h-6v6h6V5zm-6 8h1.5v1.5H13V13zm1.5 1.5H16V16h-1.5v-1.5zM16 13h1.5v1.5H16V13zm-3 3h1.5v1.5H13V16zm1.5 1.5H16V19h-1.5v-1.5zM16 16h1.5v1.5H16V16zm1.5-1.5H19V16h-1.5v-1.5zm0 3H19V19h-1.5v-1.5zM22 7h-2V4h-3V2h5v5zm0 15v-5h-2v3h-3v2h5zM2 22h5v-2H4v-3H2v5zM2 2v5h2V4h3V2H2z"/></svg>`;
      const _iPin    = iconPin(14);
      const _iFolder = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;
      const _iPlus   = iconPlus(14);
      const _iEdit   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm18.71-10.8a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>`;
      const fid = album.folderId;
      _showDetailDropdown(e.currentTarget, [
        { icon: _iPlay,   label: t('ctx_play'),         action: () => App.onAlbumPlay?.(album) },
        { icon: _iScan,   label: t('ctx_send_to_scan'), action: () => App.onSendToScan?.({id: fid, name: album.name}) },
        { icon: _iPin,    label: t('ctx_pin_to_home'),  action: () => App.onTogglePin?.({id: fid, name: album.name, type: 'folder', isFolder: true, thumbnailUrl: album.coverUrl || null, folderType: 'album', artist: album.artist || null}) },
        { icon: _iFolder, label: t('ctx_go_to_folder'), action: () => App.onAlbumGoToFolder?.({folderId: fid, name: album.name}) },
        { icon: _iPlus,   label: t('add_to_pl'),        action: ev => App.onAlbumShowPlaylistPicker?.(ev, album) },
        { divider: true },
        { icon: _iEdit,   label: t('ctx_edit_album'),   action: _toggleAlbumEditPanel },
      ]);
    });

    // Track whether the user clicked "Aplicar a todas" for the cover URL field.
    // Set to true after a successful immediate save so "Guardar" also re-applies
    // (in case the user typed a different URL afterwards).
    // Reset on each panel open so toggling doesn't persist across separate edit sessions.
    let _pendingApplyCoverToAll = false;

    // "Aplicar a todas" — writes a single field to every track immediately.
    // All three fields (artist, album, cover) behave identically:
    //   • button shows '…' while saving, then '✓', then restores
    //   • onAlbumEdit shows a toast with the number of songs updated
    //   • cover also sets _pendingApplyCoverToAll so "Guardar" re-applies if URL changed
    editPanel.querySelectorAll('.album-edit-apply-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const field    = btn.dataset.apply;           // 'artist' | 'album' | 'cover'
        const inputEl  = editPanel.querySelector(`[data-field="${field === 'cover' ? 'coverUrl' : field}"]`);
        const value    = inputEl?.value.trim();
        if (!value) return;

        btn.disabled = true;
        const orig = btn.textContent;
        btn.textContent = '…';
        try {
          if (field === 'cover') {
            // Save cover URL to every song + folder record immediately.
            // applyCoverToAll:true writes thumbnailUrl on each individual song so
            // covers survive session restarts (not just the in-memory live update).
            await App.onAlbumEdit?.(folderId, { coverUrl: value }, songs.map(s => s.id), { applyCoverToAll: true });
            _pendingApplyCoverToAll = true;
            btn.classList.add('album-edit-apply-btn--active');
          } else {
            await App.onAlbumEdit?.(folderId, { [field]: value }, songs.map(s => s.id));
            // Refresh header display for artist / album fields
            if (field === 'artist') {
              const subEl = entity.querySelector('.lib-detail-entity-sub');
              if (subEl) subEl.textContent = [value, songs.length + ' canciones'].filter(Boolean).join(' · ');
              container.querySelectorAll('.top-list-item .top-list-artist').forEach(el => {
                el.textContent = value;
              });
            }
            if (field === 'album') {
              const nameEl = entity.querySelector('.lib-detail-entity-name');
              if (nameEl) nameEl.textContent = value;
            }
          }
          btn.textContent = '✓';
          setTimeout(() => { btn.disabled = false; btn.textContent = orig; }, 1500);
        } catch {
          btn.disabled = false; btn.textContent = orig;
        }
      });
    });

    // "Resetear ID3" — restore all songs to their embedded ID3 values
    editPanel.querySelector('.album-edit-reset-id3-btn').addEventListener('click', async () => {
      const btn  = editPanel.querySelector('.album-edit-reset-id3-btn');
      const orig = btn.textContent;
      btn.disabled = true; btn.textContent = t('btn_resetting'); btn.classList.add('resetting');
      try {
        await App.onAlbumResetId3?.(folderId, songs.map(s => s.id));
        btn.classList.remove('resetting'); btn.textContent = '✓ ID3';
        setTimeout(() => {
          btn.disabled = false; btn.textContent = orig;
          editPanel.classList.remove('open');
          entity.classList.remove('album-editing');
        }, 1500);
      } catch {
        btn.disabled = false; btn.textContent = orig; btn.classList.remove('resetting');
      }
    });

    // Save → write to DB via App
    editPanel.querySelector('.album-edit-save-btn').addEventListener('click', async () => {
      const btn      = editPanel.querySelector('.album-edit-save-btn');
      const artist   = editPanel.querySelector('[data-field="artist"]').value.trim();
      const albumVal = editPanel.querySelector('[data-field="album"]').value.trim();
      const year     = editPanel.querySelector('[data-field="year"]').value.trim();
      const coverUrl = editPanel.querySelector('[data-field="coverUrl"]').value.trim();
      const applyCoverToAll = _pendingApplyCoverToAll;
      btn.disabled = true; btn.textContent = t('saving');
      try {
        await App.onAlbumEdit?.(folderId, { artist, album: albumVal, year, coverUrl }, songs.map(s => s.id), { applyCoverToAll });
        btn.textContent = t('saved_ok');
        // ── Update header display immediately ─────────────────────
        const nameEl = entity.querySelector('.lib-detail-entity-name');
        const subEl  = entity.querySelector('.lib-detail-entity-sub');
        const yearEl = entity.querySelector('.lib-detail-entity-year');
        const artEl  = entity.querySelector('.lib-detail-entity-art');
        if (nameEl && albumVal) nameEl.textContent = albumVal;
        if (subEl)              subEl.textContent  = [artist, `${songs.length} ${t('lbl_songs')}`].filter(Boolean).join(' · ');
        if (year) {
          if (yearEl) {
            // Preserve format badge (it's a child <span>) while updating the year text
            const badge = yearEl.querySelector('.album-format-badge');
            yearEl.textContent = `(${year})`;
            if (badge) { yearEl.appendChild(document.createTextNode(' ')); yearEl.appendChild(badge); }
          } else {
            // yearEl didn't exist yet (album had no year) — create it before nameEl
            const newYearEl = document.createElement('div');
            newYearEl.className = 'lib-detail-entity-year';
            newYearEl.textContent = `(${year})`;
            const infoEl = entity.querySelector('.lib-detail-entity-info');
            if (infoEl && nameEl) infoEl.insertBefore(newYearEl, nameEl);
          }
        }
        // Cover art
        if (artEl && coverUrl) {
          artEl.innerHTML = `<img src="${escHtml(coverUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)">`;
        }
        // ── Update every song row in the list ─────────────────────
        container.querySelectorAll('.top-list-item').forEach(row => {
          if (artist) {
            const artistEl = row.querySelector('.top-list-artist');
            if (artistEl) artistEl.textContent = artist;
          }
          // Only replace individual song thumbnails when "Apply to All" was requested.
          // Without it the header art already updated above; song rows keep their own covers.
          if (coverUrl && applyCoverToAll) {
            const thumb = row.querySelector('.top-list-thumb');
            if (thumb) {
              const eqBars = thumb.querySelector('.eq-bars');
              thumb.innerHTML = `<img src="${escHtml(coverUrl)}" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)">`;
              if (eqBars) thumb.appendChild(eqBars);
            }
          }
        });
        // Reset the "apply to all" flag now that save is done
        _pendingApplyCoverToAll = false;
        setTimeout(() => {
          btn.disabled = false; btn.textContent = t('save_btn');
          editPanel.classList.remove('open');
          entity.classList.remove('album-editing');
        }, 1500);
      } catch {
        btn.disabled = false; btn.textContent = t('save_btn');
      }
    });

    // "Editar canciones" — toggle inline rename on every track title
    editPanel.querySelector('.album-edit-track-btn').addEventListener('click', () => {
      const topList = container.querySelector('.top-list');
      if (!topList) return;
      const btn       = editPanel.querySelector('.album-edit-track-btn');
      const isEditing = topList.classList.toggle('track-editing');
      btn.textContent = isEditing ? t('edit_tracks_done') : t('edit_tracks_btn');
      btn.classList.toggle('album-edit-track-btn--active', isEditing);

      topList.querySelectorAll('.top-list-item').forEach(row => {
        const titleEl = row.querySelector('.top-list-title');
        if (!titleEl) return;
        const songId = row.dataset.id;

        if (isEditing) {
          // Replace static text with an editable input
          const currentName = titleEl.textContent.trim();
          const inp = document.createElement('input');
          inp.className  = 'track-rename-input';
          inp.value      = currentName;
          inp.dataset.original = currentName;
          titleEl.textContent = '';
          titleEl.appendChild(inp);

          const _saveRename = async () => {
            const newName  = inp.value.trim();
            const original = inp.dataset.original;
            if (!newName || newName === original) return;
            try {
              await App.onTrackRename?.(songId, newName);
              inp.dataset.original = newName;
            } catch { inp.value = original; }
          };

          inp.addEventListener('keydown', e => {
            if (e.key === 'Enter')  { e.preventDefault(); _saveRename().then(() => inp.blur()); }
            if (e.key === 'Escape') { inp.value = inp.dataset.original; inp.blur(); }
          });
          inp.addEventListener('blur', _saveRename);
        } else {
          // Restore static text using current (possibly edited) value
          const inp = titleEl.querySelector('.track-rename-input');
          titleEl.textContent = inp ? (inp.value.trim() || inp.dataset.original) : titleEl.textContent;
        }
      });
    });

    container.appendChild(entity);
    container.appendChild(editPanel);

    // ── Autocomplete for artist / album fields (album detail) ──────────────
    if (typeof App !== 'undefined' && App.getMetaSuggestions) {
      const artistInput = editPanel.querySelector('[data-field="artist"]');
      const albumInput  = editPanel.querySelector('[data-field="album"]');
      if (artistInput) _attachAutocomplete(artistInput, () => App.getMetaSuggestions().then(s => s.artists));
      if (albumInput)  _attachAutocomplete(albumInput,  () => App.getMetaSuggestions().then(s => s.albums));
    }

    if (songs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = `<p>Sin canciones registradas</p>`;
      container.appendChild(empty);
      return;
    }

    // Songs in top-list style
    const list = document.createElement('div');
    list.className = 'top-list';

    songs.forEach((song, i) => {
      const row = document.createElement('div');
      row.className = 'top-list-item';
      row.dataset.id = song.id;
      row.dataset.searchKey = norm((song.displayName || song.name || ''));

      const _durSec = song.durationSec > 0 ? song.durationSec : (song.durationMs > 0 ? song.durationMs / 1000 : 0);
      const _durStr = _durSec > 0 ? formatTime(Math.round(_durSec)) : '';

      row.innerHTML = `
        <div class="top-list-rank">${i + 1}</div>
        <div class="top-list-thumb">
          <div style="display:flex;align-items:center;justify-content:center;color:var(--text-disabled)">${iconMusicNote(22)}</div>
          ${song.thumbnailUrl ? `<img src="${escHtml(song.thumbnailUrl)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
          <div class="eq-bars"><div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div></div>
        </div>
        <div class="top-list-info">
          <div class="top-list-title">${escHtml(song.displayName || song.name || '')}</div>
          <div class="top-list-artist">${escHtml(song.artist || '')}</div>
        </div>
        ${_durStr ? `<span class="top-list-dur">${escHtml(_durStr)}</span>` : '<span class="top-list-dur"></span>'}
        <button class="btn-more" aria-label="Más opciones">${iconDots()}</button>
      `;

      row.querySelector('.btn-more').addEventListener('click', e => {
        e.stopPropagation();
        showContextMenu(e, 'song', song);
      });

      row.addEventListener('click', e => {
        if (e.target.closest('.btn-more')) return;
        if (e.target.closest('.track-rename-input')) return; // don't play while renaming
        // Pass the full album song list so the player queues the whole album
        // starting from the clicked track (with radio refill when ≤ 2 remain).
        if (typeof App !== 'undefined') App.onSongClick(song, songs);
      });

      if (typeof App !== 'undefined') App._cacheItem?.(song);
      list.appendChild(row);
    });

    container.appendChild(list);
  }

  /**
   * Render albums grid (home-card style) into #lib-detail-content.
   * @param {Object[]} albums - [{ name, artist, songCount, coverUrl }]
   */
  function renderLibraryAlbums(albums) {
    const container = document.getElementById('lib-detail-content');
    if (!container) return;
    container.innerHTML = '';

    if (albums.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 14.5c-2.49 0-4.5-2.01-4.5-4.5S9.51 7.5 12 7.5s4.5 2.01 4.5 4.5-2.01 4.5-4.5 4.5zm0-5.5c-.55 0-1 .45-1 1s.45 1 1 1 1-.45 1-1-.45-1-1-1z"/></svg>
          <p>Sin álbumes en tu biblioteca</p>
        </div>`;
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'lib-album-grid';

    albums.forEach(album => {
      const card = _buildAlbumCard(album);
      card.dataset.searchKey = norm(album.name + ' ' + (album.artist || ''));
      if (album.folderId) card.dataset.folderId = album.folderId;
      grid.appendChild(card);
    });

    container.appendChild(grid);
  }

  /**
   * Append a batch of album cards to the existing .lib-album-grid.
   * Called by the pagination system when the user scrolls near the bottom.
   * @param {Object[]} albums
   */
  function appendAlbums(albums) {
    const grid = document.querySelector('#lib-detail-content .lib-album-grid');
    if (!grid || !albums.length) return;
    albums.forEach(album => {
      const card = _buildAlbumCard(album);
      card.dataset.searchKey = norm(album.name + ' ' + (album.artist || ''));
      if (album.folderId) card.dataset.folderId = album.folderId;
      grid.appendChild(card);
    });
  }

  /** Build a single home-card-style album card. */
  function _buildAlbumCard(album, fromArtist) {
    // v3.5.738: fromArtist = artista desde cuya página se abrió → "Atrás" vuelve a ese artista
    const ALBUM_COLORS = ['#1A1635','#0D2A1E','#0D1F35','#2A150D','#1A1220','#1A2A10','#2A1A10'];
    const hash  = [...(album.name || '')].reduce((a, c) => a + c.charCodeAt(0), 0);
    const albBg = ALBUM_COLORS[Math.abs(hash) % ALBUM_COLORS.length];

    const card = document.createElement('div');
    card.className = 'home-card';
    card.style.cursor = 'pointer';
    card.dataset.searchKey = norm(album.name + ' ' + (album.artist || ''));

    const songLabel = album.songCount === 1 ? '1 canción' : `${album.songCount} canciones`;

    card.innerHTML = `
      <div class="home-card-art" style="background:${albBg}"${album.hasManual && album.coverUrl ? ' data-manual-cover="1"' : ''}>
        ${album.coverUrl
          ? `<img src="${escHtml(album.coverUrl)}" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-md)">`
          : `<svg viewBox="0 0 24 24" fill="currentColor" style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:25%;height:auto;color:var(--text-muted)"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 14.5c-2.49 0-4.5-2.01-4.5-4.5S9.51 7.5 12 7.5s4.5 2.01 4.5 4.5-2.01 4.5-4.5 4.5zm0-5.5c-.55 0-1 .45-1 1s.45 1 1 1 1-.45 1-1-.45-1-1-1z"/></svg>`
        }
      </div>
      <button class="home-card-more album-card-more" aria-label="Más opciones">${iconDots(14)}</button>
      ${(album.rescannedAt || album.hasManual || album.year || album.format) ? `<div class="home-card-year">${[album.rescannedAt ? '<span class="album-rescan-dot"></span>' : '', album.hasManual ? '<span class="album-manual-dot"></span>' : '', album.year ? `(${escHtml(album.year)})` : '', album.format ? `<span class="album-format-badge">${escHtml(album.format)}</span>` : ''].filter(Boolean).join(' ')}</div>` : ''}
      <div class="home-card-name">${escHtml(album.name)}</div>
      ${album.artist ? `<div class="home-card-sub">${escHtml(album.artist)}</div>` : ''}
      <div class="home-card-count">${escHtml(songLabel)}</div>
    `;

    // Art area → drill into album detail
    card.querySelector('.home-card-art').addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof App !== 'undefined') App.onAlbumClick?.(album, fromArtist || null);
    });

    // Text area → also drill in (clicking anywhere except the 3-dot)
    card.addEventListener('click', (e) => {
      if (e.target.closest('.album-card-more')) return;
      if (typeof App !== 'undefined') App.onAlbumClick?.(album, fromArtist || null);
    });

    // 3-dot → context menu
    card.querySelector('.album-card-more').addEventListener('click', (e) => {
      e.stopPropagation();
      showContextMenu(e, 'lib_album', album);
    });

    return card;
  }

  /* ── Library — Playlists ─────────────────────────────────── */

  /**
   * Render playlists into the Playlists tab.
   * @param {Object[]} playlists - array of { id, name, songs: [], coverUrls: [] }
   */
  /* ── Library — Collections ─────────────────────────────────── */

  /**
   * Render collections grid (album-card style) into #lib-detail-content.
   * @param {Object[]} collections
   */
  function renderCollections(collections) {
    const container = document.getElementById('lib-detail-content');
    if (!container) return;
    container.innerHTML = '';

    if (collections.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <svg width="46" height="40" viewBox="0 0 361.54 315.2" fill="currentColor"><path d="M136.81,41.58C61.25,41.58,0,102.83,0,178.39s61.25,136.81,136.81,136.81,136.81-61.25,136.81-136.81S212.37,41.58,136.81,41.58ZM136.81,239.6c-33.8,0-61.21-27.4-61.21-61.21s27.4-61.21,61.21-61.21,61.21,27.4,61.21,61.21-27.4,61.21-61.21,61.21ZM136.81,191.78c-7.39,0-13.39-5.99-13.39-13.39s5.99-13.39,13.39-13.39,13.39,5.99,13.39,13.39-5.99,13.39-13.39,13.39ZM361.54,126.94c0,54.17-33.93,100.4-81.69,118.63,9.59-20.39,14.96-43.16,14.96-67.18,0-78.52-57.28-143.65-132.33-155.91C182.95,8.31,207.8,0,234.6,0c70.11,0,126.94,56.83,126.94,126.94Z"/></svg>
          <p>No hay colecciones en tu biblioteca.<br><span style="font-size:0.85em;color:var(--text-muted)">Los folders con más de 3 artistas distintos aparecen aquí.</span></p>
        </div>`;
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'lib-album-grid';

    collections.forEach(col => {
      const card = _buildCollectionCard(col);
      grid.appendChild(card);
    });

    container.appendChild(grid);
  }

  /** Build a single collection card (album-card style, mosaic or single cover). */
  function _buildCollectionCard(col) {
    const COL_COLORS = ['#1A1635','#0D2A1E','#0D1F35','#2A150D','#1A1220','#1A2A10','#2A1A10'];
    const hash   = [...(col.name || '')].reduce((a, c) => a + c.charCodeAt(0), 0);
    const colBg  = COL_COLORS[Math.abs(hash) % COL_COLORS.length];

    const card = document.createElement('div');
    card.className = 'home-card';
    card.style.cursor = 'pointer';
    card.dataset.searchKey = norm(col.name);
    if (col.folderId) card.dataset.folderId = col.folderId;

    // Cover: manual URL → single image; any song cover → single image; nothing → SVG icon.
    // Blob covers without a URL are injected async by _patchGridBlobCovers after render.
    const _colIcon = `<svg viewBox="0 0 361.54 315.2" fill="currentColor" style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:25%;height:auto;color:var(--text-muted)"><path d="M136.81,41.58C61.25,41.58,0,102.83,0,178.39s61.25,136.81,136.81,136.81,136.81-61.25,136.81-136.81S212.37,41.58,136.81,41.58ZM136.81,239.6c-33.8,0-61.21-27.4-61.21-61.21s27.4-61.21,61.21-61.21,61.21,27.4,61.21,61.21-27.4,61.21-61.21,61.21ZM136.81,191.78c-7.39,0-13.39-5.99-13.39-13.39s5.99-13.39,13.39-13.39,13.39,5.99,13.39,13.39-5.99,13.39-13.39,13.39ZM361.54,126.94c0,54.17-33.93,100.4-81.69,118.63,9.59-20.39,14.96-43.16,14.96-67.18,0-78.52-57.28-143.65-132.33-155.91C182.95,8.31,207.8,0,234.6,0c70.11,0,126.94,56.83,126.94,126.94Z"/></svg>`;
    const _coverUrl = col.manualCoverUrl || (col.mosaicUrls?.length ? col.mosaicUrls[0] : null);
    let artHtml;
    let artClass = 'home-card-art lib-collection-art';
    let artStyle = `background:${colBg}`;

    if (_coverUrl) {
      artHtml = `<img src="${escHtml(_coverUrl)}" alt="" loading="lazy"` +
        ` style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-md)"` +
        ` onerror="this.style.display='none'">`;
    } else {
      artHtml = _colIcon;
    }

    const hasMeta = col.rescannedAt || col.hasManual || col.format;
    const metaHtml = hasMeta
      ? `<div class="home-card-year">${[
          col.rescannedAt ? '<span class="album-rescan-dot"></span>' : '',
          col.hasManual   ? '<span class="album-manual-dot"></span>' : '',
          col.format      ? `<span class="album-format-badge">${escHtml(col.format)}</span>` : '',
        ].filter(Boolean).join(' ')}</div>`
      : '';

    const songLabel = col.songCount === 1 ? '1 canción' : `${col.songCount} canciones`;
    const artistLabel = col.artistCount ? `${col.artistCount} artistas` : '';

    // Breadcrumb: show parent segments (all except the last, which is the folder name)
    let pathHtml = '';
    if (col.path) {
      const parts = col.path.split(' › ');
      const parentPath = parts.length > 1 ? parts.slice(0, -1).join(' › ') : '';
      if (parentPath) {
        pathHtml = `<div class="home-card-path">${escHtml(parentPath)}</div>`;
      }
    }

    card.innerHTML = `
      <div class="${artClass}"${artStyle ? ` style="${artStyle}"` : ''}${col.manualCoverUrl ? ' data-manual-cover="1"' : ''}>${artHtml}</div>
      <button class="home-card-more collection-card-more" aria-label="Más opciones">${iconDots(14)}</button>
      ${metaHtml}
      <div class="home-card-name">${escHtml(col.name)}</div>
      <div class="home-card-count">${[artistLabel, songLabel].filter(Boolean).join(' · ')}</div>
      ${pathHtml}
    `;

    card.querySelector('.home-card-art').addEventListener('click', e => {
      e.stopPropagation();
      if (typeof App !== 'undefined') App.onCollectionClick?.(col);
    });
    card.addEventListener('click', e => {
      if (e.target.closest('.collection-card-more')) return;
      if (typeof App !== 'undefined') App.onCollectionClick?.(col);
    });
    card.querySelector('.collection-card-more').addEventListener('click', e => {
      e.stopPropagation();
      showContextMenu(e, 'lib_collection', col);
    });

    return card;
  }

  /**
   * Render collection detail: back + header (editable) + song list.
   * @param {Object}   collection  — { name, manualCoverUrl, mosaicUrls, songCount, folderId, ... }
   * @param {Object[]} songs       — enriched song array
   */
  function renderLibraryCollectionDetail(collection, songs) {
    const container = document.getElementById('lib-detail-content');
    if (!container) return;
    container.innerHTML = '';

    // ── Back row (with rescan button) ──────────────────────────
    const backRow = document.createElement('div');
    backRow.className = 'lib-back-header';
    backRow.innerHTML = `
      <button class="lib-back-btn">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>
        Colecciones
      </button>
      <button class="lib-rescan-btn" title="Rescan ítems de esta colección" aria-label="Rescan">
        <svg class="lib-rescan-icon" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>
        <span>${t('rescan_btn')}</span>
      </button>
      <div class="dot-legend dot-legend--album-back">
        <span class="dot-legend-item col-detail-legend-rescan" style="display:${collection.rescannedAt ? '' : 'none'}">
          <span class="dot-legend-dot" style="background:#4caf50"></span>
          <span class="dot-legend-label dot-legend-rescan">${t('lbl_rescanned')}</span>
        </span>
        <span class="dot-legend-item col-detail-legend-manual" style="display:${collection.hasManual ? '' : 'none'}">
          <span class="dot-legend-dot" style="background:#4a90e2"></span>
          <span class="dot-legend-label dot-legend-manual">${t('lbl_manual_edit')}</span>
        </span>
      </div>`;
    backRow.querySelector('.lib-back-btn').addEventListener('click', () => {
      if (typeof App !== 'undefined') App._libGoBack('collections');
    });
    const rescanBtn  = backRow.querySelector('.lib-rescan-btn');
    const rescanIcon = rescanBtn.querySelector('.lib-rescan-icon');
    const rescanSpan = rescanBtn.querySelector('span');
    const folderId   = collection.folderId;
    let _colBtnRunning = false;
    rescanBtn.addEventListener('click', () => {
      if (typeof App === 'undefined') return;
      if (_colBtnRunning) {
        App.stopAlbumRescan();
        if (rescanSpan) rescanSpan.textContent = t('rescan_stopping_btn');
        rescanBtn.disabled = true;
        return;
      }
      _colBtnRunning = true;
      rescanBtn.disabled = false;
      rescanBtn.classList.add('scanning');
      if (rescanSpan) rescanSpan.textContent = t('rescan_stop_btn');
      rescanIcon.style.animation = 'spin 1s linear infinite';
      App.onAlbumRescan(songs, folderId).finally(() => {
        _colBtnRunning = false;
        rescanBtn.disabled = false;
        rescanBtn.classList.remove('scanning');
        rescanIcon.style.animation = '';
        if (rescanSpan) rescanSpan.textContent = t('rescan_btn');
      });
    });
    container.appendChild(backRow);

    // ── Collection header row ──────────────────────────────────
    const COL_COLORS = ['#1A1635','#0D2A1E','#0D1F35','#2A150D','#1A1220','#1A2A10','#2A1A10'];
    const hash  = [...(collection.name || '')].reduce((a, c) => a + c.charCodeAt(0), 0);
    const colBg = COL_COLORS[Math.abs(hash) % COL_COLORS.length];

    // Build mosaic from enriched songs — include blob: URLs since they're valid this session.
    // Up to 4 distinct covers, deduped by URL.
    const _localMosaicUrls = [];
    { const seen = new Set();
      for (const s of songs) {
        if (_localMosaicUrls.length >= 4) break;
        if (s.thumbnailUrl && !seen.has(s.thumbnailUrl)) {
          seen.add(s.thumbnailUrl);
          _localMosaicUrls.push(s.thumbnailUrl);
        }
      }
    }

    const _detailCoverUrl = collection.manualCoverUrl || (_localMosaicUrls.length ? _localMosaicUrls[0] : null);
    let artHtml;
    if (_detailCoverUrl) {
      artHtml = `<img src="${escHtml(_detailCoverUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)" onerror="this.style.display='none'">`;
    } else {
      artHtml = `<svg viewBox="0 0 361.54 315.2" fill="currentColor" style="width:50%;height:auto;color:var(--text-secondary)"><path d="M136.81,41.58C61.25,41.58,0,102.83,0,178.39s61.25,136.81,136.81,136.81,136.81-61.25,136.81-136.81S212.37,41.58,136.81,41.58ZM136.81,239.6c-33.8,0-61.21-27.4-61.21-61.21s27.4-61.21,61.21-61.21,61.21,27.4,61.21,61.21-27.4,61.21-61.21,61.21ZM136.81,191.78c-7.39,0-13.39-5.99-13.39-13.39s5.99-13.39,13.39-13.39,13.39,5.99,13.39,13.39-5.99,13.39-13.39,13.39ZM361.54,126.94c0,54.17-33.93,100.4-81.69,118.63,9.59-20.39,14.96-43.16,14.96-67.18,0-78.52-57.28-143.65-132.33-155.91C182.95,8.31,207.8,0,234.6,0c70.11,0,126.94,56.83,126.94,126.94Z"/></svg>`;
    }

    // Pre-fill the URL input with the manually set collection-level cover only.
    // Never fall back to a song's individual URL — that belongs to the song, not the collection.
    const prefillCoverUrl = (collection.manualCoverUrl && !collection.manualCoverUrl.startsWith('blob:'))
      ? collection.manualCoverUrl
      : '';

    const entity = document.createElement('div');
    entity.id        = 'lib-collection-hdr';
    entity.className = 'lib-detail-entity';
    entity.innerHTML = `
      <div class="lib-detail-entity-art lib-col-detail-art" style="background:${colBg}">${artHtml}</div>
      <div class="lib-detail-entity-info">
        ${collection.format ? `<div class="lib-detail-entity-year"><span class="album-format-badge">${escHtml(collection.format)}</span></div>` : ''}
        <div class="lib-detail-entity-name lib-col-detail-name">${escHtml(collection.name)}</div>
        <div class="lib-detail-entity-sub">${escHtml(`${collection.artistCount || ''} artistas · ${songs.length} canciones`)}</div>
      </div>
      <button class="lib-detail-entity-more" title="${t('ctx_edit_collection')}" aria-label="${t('ctx_edit_collection')}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
      </button>
      <button class="album-entity-close-btn" title="Cerrar" aria-label="Cerrar edición">✕</button>`;

    _injectEntityBg(entity, collection.manualCoverUrl || collection.mosaicUrls?.[0] || null);

    // ── Inline edit panel (same pattern as album detail) ──
    const editPanel = document.createElement('div');
    editPanel.className = 'album-edit-panel'; // reuses album panel CSS
    editPanel.innerHTML = `
      <div class="album-edit-actions">
        <button class="album-edit-reset-id3-btn">${t('btn_reset_id3')}</button>
        <button class="album-edit-save-btn">${t('save_btn')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_name')}</label>
        <input class="album-edit-input" data-field="name" value="${escHtml(collection.name || '')}" placeholder="${t('lbl_name')}">
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_year')}</label>
        <input class="album-edit-input" data-field="year" value="${escHtml(collection.year || '')}" placeholder="${t('lbl_year_ph')}" style="max-width:80px">
        <button class="album-edit-apply-btn" data-apply="year" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">Cover URL</label>
        <input class="album-edit-input" data-field="coverUrl" value="${escHtml(prefillCoverUrl)}" placeholder="https://…">
        <button class="album-edit-apply-btn" data-apply="coverUrl" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>`;

    // Opens/closes the edit panel — called from the dropdown "Edit" option
    const _toggleCollectionEditPanel = () => {
      const isOpen = editPanel.classList.toggle('open');
      entity.classList.toggle('album-editing', isOpen);
      // No auto-focus — user chooses which field to edit first
    };

    // Close button (✕ over the 3-dots): close the edit panel without saving
    entity.querySelector('.album-entity-close-btn').addEventListener('click', () => {
      editPanel.classList.remove('open');
      entity.classList.remove('album-editing');
    });

    // ⋮ button → action dropdown
    entity.querySelector('.lib-detail-entity-more').addEventListener('click', e => {
      e.stopPropagation();
      const _iPlay   = iconPlay(14);
      const _iScan   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9.5 6.5v3h-3v-3h3M11 5H5v6h6V5zm-1.5 9.5v3h-3v-3h3M11 13H5v6h6v-6zm6.5-6.5v3h-3v-3h3M19 5h-6v6h6V5zm-6 8h1.5v1.5H13V13zm1.5 1.5H16V16h-1.5v-1.5zM16 13h1.5v1.5H16V13zm-3 3h1.5v1.5H13V16zm1.5 1.5H16V19h-1.5v-1.5zM16 16h1.5v1.5H16V16zm1.5-1.5H19V16h-1.5v-1.5zm0 3H19V19h-1.5v-1.5zM22 7h-2V4h-3V2h5v5zm0 15v-5h-2v3h-3v2h5zM2 22h5v-2H4v-3H2v5zM2 2v5h2V4h3V2H2z"/></svg>`;
      const _iPin    = iconPin(14);
      const _iFolder = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;
      const _iPlus   = iconPlus(14);
      const _iEdit   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm18.71-10.8a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>`;
      _showDetailDropdown(e.currentTarget, [
        { icon: _iPlay,   label: t('ctx_play'),         action: () => App.onCollectionPlay?.(collection) },
        { icon: _iScan,   label: t('ctx_send_to_scan'), action: () => App.onSendToScan?.({id: folderId, name: collection.name}) },
        { icon: _iPin,    label: t('ctx_pin_to_home'),  action: () => App.onTogglePin?.({id: folderId, name: collection.name, type: 'folder', isFolder: true, thumbnailUrl: collection.manualCoverUrl || null, folderType: 'collection'}) },
        { icon: _iFolder, label: t('ctx_go_to_folder'), action: () => App.onAlbumGoToFolder?.({folderId, name: collection.name}) },
        { icon: _iPlus,   label: t('add_to_pl'),        action: ev => App.onAlbumShowPlaylistPicker?.(ev, {folderId, name: collection.name, _isAlbum: true}) },
        { divider: true },
        { icon: _iEdit,   label: t('ctx_edit_collection'), action: _toggleCollectionEditPanel },
      ]);
    });

    // Helper: resolve the full list of songs in this collection, seeding DB records
    // if the collection hasn't been scanned yet.
    async function _getCollectionTargets() {
      let targets = songs.length > 0 ? songs : [];
      if (targets.length === 0) {
        const all = await DB.getAllMeta();
        targets = all.filter(m => m.folderId === folderId);
      }
      if (targets.length === 0 && typeof Drive !== 'undefined' && typeof Auth !== 'undefined' && Auth.getValidToken()) {
        const driveResult = await Drive.listFolderAll(folderId).catch(() => null);
        const audioFiles  = (driveResult?.files || []).filter(f =>
          f.mimeType?.startsWith('audio/') ||
          /\.(mp3|m4a|flac|ogg|wav|aac|opus)$/i.test(f.name || '')
        );
        for (const f of audioFiles) {
          await DB.setMeta(f.id, { id: f.id, folderId, name: f.name || f.id, mimeType: f.mimeType || null }).catch(() => {});
        }
        const refreshed = await DB.getAllMeta();
        targets = refreshed.filter(m => m.folderId === folderId);
      }
      return targets;
    }

    // "Aplicar a todas" — applies year or cover URL to every song in the collection.
    editPanel.querySelectorAll('.album-edit-apply-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const field = btn.dataset.apply; // 'year' | 'coverUrl'
        const value = editPanel.querySelector(`[data-field="${field}"]`)?.value.trim();
        if (!value || !folderId) return;
        const orig = btn.textContent;
        btn.disabled = true; btn.textContent = '…';
        try {
          const targets = await _getCollectionTargets();
          const nowTs   = Date.now();
          let applied   = 0;
          for (const m of targets) {
            if (field === 'coverUrl') {
              await DB.setMeta(m.id, { thumbnailUrl: value, manualAt: nowTs }).catch(() => {});
              const thumb = container.querySelector(`.top-list-item[data-id="${CSS.escape(m.id)}"] .top-list-thumb`);
              if (thumb) thumb.innerHTML = `<img src="${escHtml(value)}" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)">`;
            } else {
              // year and any future text fields
              await DB.setMeta(m.id, { [field]: value, manualAt: nowTs }).catch(() => {});
            }
            applied++;
          }
          btn.textContent = `✓ ${applied}`;
          setTimeout(() => { btn.disabled = false; btn.textContent = orig; }, 2500);
        } catch (err) {
          console.warn('[col apply-all]', err);
          btn.disabled = false; btn.textContent = orig;
        }
      });
    });

    // "Resetear ID3" — restore all songs in the collection to their embedded ID3 values
    editPanel.querySelector('.album-edit-reset-id3-btn').addEventListener('click', async () => {
      const btn  = editPanel.querySelector('.album-edit-reset-id3-btn');
      const orig = btn.textContent;
      btn.disabled = true; btn.textContent = t('btn_resetting'); btn.classList.add('resetting');
      try {
        await App.onAlbumResetId3?.(folderId, songs.map(s => s.id));
        btn.classList.remove('resetting'); btn.textContent = '✓ ID3';
        setTimeout(() => {
          btn.disabled = false; btn.textContent = orig;
          editPanel.classList.remove('open');
          entity.classList.remove('album-editing');
        }, 1500);
      } catch {
        btn.disabled = false; btn.textContent = orig; btn.classList.remove('resetting');
      }
    });

    // Save → persist name + year + coverUrl to DB, update header in-place
    editPanel.querySelector('.album-edit-save-btn').addEventListener('click', async () => {
      const btn      = editPanel.querySelector('.album-edit-save-btn');
      const name     = editPanel.querySelector('[data-field="name"]').value.trim();
      const year     = editPanel.querySelector('[data-field="year"]').value.trim();
      const coverUrl = editPanel.querySelector('[data-field="coverUrl"]').value.trim();
      btn.disabled = true; btn.textContent = t('saving');
      try {
        await DB.saveCollection(folderId, {
          ...(name     ? { name }     : {}),
          ...(year     ? { year }     : {}),
          ...(coverUrl ? { coverUrl } : {}),
        });
        // Write year to all songs in the collection so individual tracks carry it
        if (year) {
          const targets = await _getCollectionTargets();
          const nowTs   = Date.now();
          await Promise.all(targets.map(m => DB.setMeta(m.id, { year, manualAt: nowTs }).catch(() => {})));
        }
        btn.textContent = t('saved_ok');

        // ── Update header display immediately ──────────────────
        const nameEl = entity.querySelector('.lib-col-detail-name');
        const artEl  = entity.querySelector('.lib-col-detail-art');
        if (nameEl && name)     nameEl.textContent = name;
        if (artEl && coverUrl) {
          artEl.innerHTML = `<img src="${escHtml(coverUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)">`;
        }

        // ── Live-show the manual-edit dot in the back-row legend only ──
        // (dots are intentionally absent from the collection entity header)
        const legendManual = container.querySelector('.col-detail-legend-manual');
        if (legendManual) legendManual.style.display = '';

        setTimeout(() => {
          btn.disabled = false; btn.textContent = t('save_btn');
          editPanel.classList.remove('open');
          entity.classList.remove('album-editing');
        }, 1500);
      } catch { btn.disabled = false; btn.textContent = t('save_btn'); }
    });

    container.appendChild(entity);
    container.appendChild(editPanel);

    // ── Autocomplete for name field (collection detail) ────────────────────
    if (typeof App !== 'undefined' && App.getMetaSuggestions) {
      const nameInput = editPanel.querySelector('[data-field="name"]');
      if (nameInput) _attachAutocomplete(nameInput, () => App.getMetaSuggestions().then(s => s.albums));
    }

    if (songs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = `<p>Sin canciones registradas</p>`;
      container.appendChild(empty);
      return;
    }

    // ── Song list ────────────────────────────────────────────────
    const list = document.createElement('div');
    list.className = 'top-list';

    songs.forEach((song, i) => {
      const row = document.createElement('div');
      row.className = 'top-list-item';
      row.dataset.id        = song.id;
      row.dataset.searchKey = norm(song.displayName || song.name || '');

      const _durSec = song.durationSec > 0 ? song.durationSec : (song.durationMs > 0 ? song.durationMs / 1000 : 0);
      const _durStr = _durSec > 0 ? formatTime(Math.round(_durSec)) : '';
      row.innerHTML = `
        <div class="top-list-rank">${i + 1}</div>
        <div class="top-list-thumb">
          <div style="display:flex;align-items:center;justify-content:center;color:var(--text-disabled)">${iconMusicNote(22)}</div>
          ${song.thumbnailUrl ? `<img src="${escHtml(song.thumbnailUrl)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
          <div class="eq-bars"><div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div></div>
        </div>
        <div class="top-list-info">
          <div class="top-list-title">${escHtml(song.displayName || song.name || '')}</div>
          <div class="top-list-artist">${escHtml([song.artist, song.album].filter(Boolean).join(' - '))}</div>
        </div>
        ${_durStr ? `<span class="top-list-dur">${escHtml(_durStr)}</span>` : '<span class="top-list-dur"></span>'}
        <button class="btn-more" aria-label="Más opciones">${iconDots()}</button>
      `;

      row.querySelector('.btn-more').addEventListener('click', e => {
        e.stopPropagation();
        showContextMenu(e, 'song', song);
      });
      row.addEventListener('click', e => {
        if (e.target.closest('.btn-more')) return;
        if (typeof App !== 'undefined') App.onSongClick(song, songs);
      });

      if (typeof App !== 'undefined') App._cacheItem?.(song);
      list.appendChild(row);
    });

    container.appendChild(list);
  }

  /* ── Browse entity headers (album / collection) ─────────── */

  /**
   * Render the album identity header inside #browse-entity-header.
   * Identical to renderLibraryAlbumDetail but without back row and without song list.
   * @param {Object}   album  — { folderId, name, artist, year, format, coverUrl, … }
   * @param {Object[]} songs  — enriched song array (used for song count + save callbacks)
   */
  function renderBrowseAlbumHeader(album, songs) {
    const container = document.getElementById('browse-entity-header');
    if (!container) return;
    container.innerHTML = '';

    const folderId = album.folderId;

    const ALBUM_COLORS = ['#1A1635','#0D2A1E','#0D1F35','#2A150D','#1A1220','#1A2A10','#2A1A10'];
    const hash   = [...(album.name || '')].reduce((a, c) => a + c.charCodeAt(0), 0);
    const albBg  = ALBUM_COLORS[Math.abs(hash) % ALBUM_COLORS.length];
    const _artistSvg = `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>`;

    const entity = document.createElement('div');
    entity.className = 'lib-detail-entity';
    entity.innerHTML = `
      <div class="lib-detail-entity-art" style="background:${albBg};color:var(--text-secondary)">
        ${album.coverUrl
          ? `<img src="${escHtml(album.coverUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)" onerror="this.style.display='none';this.nextElementSibling.style.display=''"><div style="display:none">${_artistSvg}</div>`
          : _artistSvg
        }
      </div>
      <div class="lib-detail-entity-info">
        ${(album.year || album.format) ? `<div class="lib-detail-entity-year">${[album.year ? `(${escHtml(album.year)})` : '', album.format ? `<span class="album-format-badge">${escHtml(album.format)}</span>` : ''].filter(Boolean).join(' ')}</div>` : ''}
        <div class="lib-detail-entity-name">${escHtml(album.name)}</div>
        <div class="lib-detail-entity-sub">${[album.artist, songs.length + ' ' + t('lbl_songs')].filter(Boolean).map(escHtml).join(' · ')}</div>
      </div>
      <button class="lib-detail-entity-more" title="${t('ctx_edit_album')}" aria-label="${t('ctx_edit_album')}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
      </button>
      <button class="album-entity-close-btn" title="Cerrar" aria-label="Cerrar edición">✕</button>`;

    _injectEntityBg(entity, album.coverUrl);

    const editPanel = document.createElement('div');
    editPanel.className = 'album-edit-panel';
    editPanel.innerHTML = `
      <div class="album-edit-actions">
        <button class="album-edit-reset-id3-btn">${t('btn_reset_id3')}</button>
        <button class="album-edit-save-btn">${t('save_btn')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_artist')}</label>
        <input class="album-edit-input" data-field="artist" value="${escHtml(album.artist || '')}" placeholder="${t('lbl_artist')}">
        <button class="album-edit-apply-btn" data-apply="artist" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_album')}</label>
        <input class="album-edit-input" data-field="album" value="${escHtml(album.name || '')}" placeholder="${t('lbl_album')}">
        <button class="album-edit-apply-btn" data-apply="album" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_year')}</label>
        <input class="album-edit-input" data-field="year" value="${escHtml(album.year || '')}" placeholder="${t('lbl_year_ph')}" style="max-width:80px">
        <button class="album-edit-apply-btn" data-apply="year" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_cover_url')}</label>
        <input class="album-edit-input" data-field="coverUrl"
          value="${escHtml((album.coverUrl && !album.coverUrl.startsWith('blob:') && album.coverUrl !== 'id3') ? album.coverUrl : '')}"
          placeholder="${(album.coverUrl && (album.coverUrl.startsWith('blob:') || album.coverUrl === 'id3')) ? t('lbl_embedded_cover') : 'https://…'}">
        <button class="album-edit-apply-btn" data-apply="cover" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>`;

    let _pendingApplyCoverToAll = false;

    const _toggleEditPanel = () => {
      const isOpen = editPanel.classList.toggle('open');
      entity.classList.toggle('album-editing', isOpen);
      if (isOpen) {
        const nameEl = entity.querySelector('.lib-detail-entity-name');
        if (nameEl) editPanel.querySelector('[data-field="album"]').value = nameEl.textContent.trim();
        const subEl = entity.querySelector('.lib-detail-entity-sub');
        if (subEl) {
          const parts = subEl.textContent.split(' · ');
          const artistText = parts.length > 1 ? parts.slice(0, -1).join(' · ') : parts[0] || '';
          editPanel.querySelector('[data-field="artist"]').value = artistText.trim();
        }
        const yearEl = entity.querySelector('.lib-detail-entity-year');
        if (yearEl) {
          const yearMatch = yearEl.textContent.match(/\((\d{4})\)/);
          editPanel.querySelector('[data-field="year"]').value = yearMatch ? yearMatch[1] : '';
        }
        const artImg = entity.querySelector('.lib-detail-entity-art img');
        const artSrc = artImg ? (artImg.getAttribute('src') || '') : '';
        const isEmbedded = artSrc.startsWith('blob:') || artSrc === 'id3';
        const externalUrl = (artSrc && !isEmbedded) ? artSrc : '';
        const coverInput = editPanel.querySelector('[data-field="coverUrl"]');
        coverInput.value       = externalUrl;
        coverInput.placeholder = (artSrc && !externalUrl) ? t('lbl_embedded_cover') : 'https://…';
        _pendingApplyCoverToAll = false;
        const coverApplyBtn = editPanel.querySelector('[data-apply="cover"]');
        if (coverApplyBtn) {
          coverApplyBtn.textContent = t('lbl_apply_to_all');
          coverApplyBtn.classList.remove('album-edit-apply-btn--active');
          coverApplyBtn.disabled = false;
        }
      }
    };

    entity.querySelector('.album-entity-close-btn').addEventListener('click', () => {
      editPanel.classList.remove('open');
      entity.classList.remove('album-editing');
    });

    entity.querySelector('.lib-detail-entity-more').addEventListener('click', e => {
      e.stopPropagation();
      const _iPlay   = iconPlay(14);
      const _iScan   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9.5 6.5v3h-3v-3h3M11 5H5v6h6V5zm-1.5 9.5v3h-3v-3h3M11 13H5v6h6v-6zm6.5-6.5v3h-3v-3h3M19 5h-6v6h6V5zm-6 8h1.5v1.5H13V13zm1.5 1.5H16V16h-1.5v-1.5zM16 13h1.5v1.5H16V13zm-3 3h1.5v1.5H13V16zm1.5 1.5H16V19h-1.5v-1.5zM16 16h1.5v1.5H16V16zm1.5-1.5H19V16h-1.5v-1.5zm0 3H19V19h-1.5v-1.5zM22 7h-2V4h-3V2h5v5zm0 15v-5h-2v3h-3v2h5zM2 22h5v-2H4v-3H2v5zM2 2v5h2V4h3V2H2z"/></svg>`;
      const _iPin    = iconPin(14);
      const _iFolder = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;
      const _iPlus   = iconPlus(14);
      const _iEdit   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm18.71-10.8a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>`;
      _showDetailDropdown(e.currentTarget, [
        { icon: _iPlay,   label: t('ctx_play'),         action: () => App.onAlbumPlay?.(album) },
        { icon: _iScan,   label: t('ctx_send_to_scan'), action: () => App.onSendToScan?.({id: folderId, name: album.name}) },
        { icon: _iPin,    label: t('ctx_pin_to_home'),  action: () => App.onTogglePin?.({id: folderId, name: album.name, type: 'folder', isFolder: true, thumbnailUrl: album.coverUrl || null, folderType: 'album', artist: album.artist || null}) },
        { icon: _iFolder, label: t('ctx_go_to_folder'), action: () => App.onAlbumGoToFolder?.({folderId, name: album.name}) },
        { icon: _iPlus,   label: t('add_to_pl'),        action: ev => App.onAlbumShowPlaylistPicker?.(ev, album) },
        { divider: true },
        { icon: _iEdit,   label: t('ctx_edit_album'),   action: _toggleEditPanel },
      ]);
    });

    editPanel.querySelectorAll('.album-edit-apply-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const field   = btn.dataset.apply;
        const inputEl = editPanel.querySelector(`[data-field="${field === 'cover' ? 'coverUrl' : field}"]`);
        const value   = inputEl?.value.trim();
        if (!value) return;
        btn.disabled = true;
        const orig = btn.textContent;
        btn.textContent = '…';
        try {
          if (field === 'cover') {
            await App.onAlbumEdit?.(folderId, { coverUrl: value }, songs.map(s => s.id), { applyCoverToAll: true });
            _pendingApplyCoverToAll = true;
            btn.classList.add('album-edit-apply-btn--active');
          } else {
            await App.onAlbumEdit?.(folderId, { [field]: value }, songs.map(s => s.id));
            if (field === 'artist') {
              const subEl = entity.querySelector('.lib-detail-entity-sub');
              if (subEl) subEl.textContent = [value, songs.length + ' ' + t('lbl_songs')].filter(Boolean).join(' · ');
            }
            if (field === 'album') {
              const nameEl = entity.querySelector('.lib-detail-entity-name');
              if (nameEl) nameEl.textContent = value;
            }
          }
          btn.textContent = '✓';
          setTimeout(() => { btn.disabled = false; btn.textContent = orig; }, 1500);
        } catch {
          btn.disabled = false; btn.textContent = orig;
        }
      });
    });

    editPanel.querySelector('.album-edit-reset-id3-btn').addEventListener('click', async () => {
      const btn  = editPanel.querySelector('.album-edit-reset-id3-btn');
      const orig = btn.textContent;
      btn.disabled = true; btn.textContent = t('btn_resetting'); btn.classList.add('resetting');
      try {
        await App.onAlbumResetId3?.(folderId, songs.map(s => s.id));
        btn.classList.remove('resetting'); btn.textContent = '✓ ID3';
        setTimeout(() => {
          btn.disabled = false; btn.textContent = orig;
          editPanel.classList.remove('open');
          entity.classList.remove('album-editing');
        }, 1500);
      } catch {
        btn.disabled = false; btn.textContent = orig; btn.classList.remove('resetting');
      }
    });

    editPanel.querySelector('.album-edit-save-btn').addEventListener('click', async () => {
      const btn         = editPanel.querySelector('.album-edit-save-btn');
      const artist      = editPanel.querySelector('[data-field="artist"]').value.trim();
      const albumVal    = editPanel.querySelector('[data-field="album"]').value.trim();
      const year        = editPanel.querySelector('[data-field="year"]').value.trim();
      const coverUrl    = editPanel.querySelector('[data-field="coverUrl"]').value.trim();
      const applyCoverToAll = _pendingApplyCoverToAll;
      btn.disabled = true; btn.textContent = t('saving');
      try {
        await App.onAlbumEdit?.(folderId, { artist, album: albumVal, year, coverUrl }, songs.map(s => s.id), { applyCoverToAll });
        btn.textContent = t('saved_ok');
        const nameEl = entity.querySelector('.lib-detail-entity-name');
        const subEl  = entity.querySelector('.lib-detail-entity-sub');
        const yearEl = entity.querySelector('.lib-detail-entity-year');
        const artEl  = entity.querySelector('.lib-detail-entity-art');
        if (nameEl && albumVal) nameEl.textContent = albumVal;
        if (subEl) subEl.textContent = [artist, `${songs.length} ${t('lbl_songs')}`].filter(Boolean).join(' · ');
        if (year) {
          if (yearEl) {
            const badge = yearEl.querySelector('.album-format-badge');
            yearEl.textContent = `(${year})`;
            if (badge) { yearEl.appendChild(document.createTextNode(' ')); yearEl.appendChild(badge); }
          } else {
            const newYearEl = document.createElement('div');
            newYearEl.className = 'lib-detail-entity-year';
            newYearEl.textContent = `(${year})`;
            const infoEl = entity.querySelector('.lib-detail-entity-info');
            if (infoEl && nameEl) infoEl.insertBefore(newYearEl, nameEl);
          }
        }
        if (artEl && coverUrl) {
          artEl.innerHTML = `<img src="${escHtml(coverUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)">`;
        }
        _pendingApplyCoverToAll = false;
        setTimeout(() => {
          btn.disabled = false; btn.textContent = t('save_btn');
          editPanel.classList.remove('open');
          entity.classList.remove('album-editing');
        }, 1500);
      } catch {
        btn.disabled = false; btn.textContent = t('save_btn');
      }
    });

    container.appendChild(entity);
    container.appendChild(editPanel);

    if (typeof App !== 'undefined' && App.getMetaSuggestions) {
      const artistInput = editPanel.querySelector('[data-field="artist"]');
      if (artistInput) _attachAutocomplete(artistInput, () => App.getMetaSuggestions().then(s => s.artists));
      const albumInput = editPanel.querySelector('[data-field="album"]');
      if (albumInput) _attachAutocomplete(albumInput, () => App.getMetaSuggestions().then(s => s.albums));
    }
  }

  /**
   * Render the collection identity header inside #browse-entity-header.
   * Identical to renderLibraryCollectionDetail but without back row and without song list.
   * @param {Object}   collection  — { folderId, name, manualCoverUrl, mosaicUrls, artistCount, … }
   * @param {Object[]} songs       — enriched song array
   */
  function renderBrowseCollectionHeader(collection, songs) {
    const container = document.getElementById('browse-entity-header');
    if (!container) return;
    container.innerHTML = '';

    const folderId = collection.folderId;

    const COL_COLORS = ['#1A1635','#0D2A1E','#0D1F35','#2A150D','#1A1220','#1A2A10','#2A1A10'];
    const hash  = [...(collection.name || '')].reduce((a, c) => a + c.charCodeAt(0), 0);
    const colBg = COL_COLORS[Math.abs(hash) % COL_COLORS.length];

    // v3.5.523/524: sin cover manual NO se usa el thumbnail de una canción al
    // azar — el placeholder es el icono de COLECCIÓN (el mismo de la librería).
    const _detailCoverUrl = collection.manualCoverUrl || null;
    let artHtml;
    if (_detailCoverUrl) {
      artHtml = `<img src="${escHtml(_detailCoverUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)" onerror="this.style.display='none'">`;
    } else {
      artHtml = `<svg viewBox="0 0 361.54 315.2" fill="currentColor" style="width:50%;height:auto;color:var(--text-secondary)"><path d="M136.81,41.58C61.25,41.58,0,102.83,0,178.39s61.25,136.81,136.81,136.81,136.81-61.25,136.81-136.81S212.37,41.58,136.81,41.58ZM136.81,239.6c-33.8,0-61.21-27.4-61.21-61.21s27.4-61.21,61.21-61.21,61.21,27.4,61.21,61.21-27.4,61.21-61.21,61.21ZM136.81,191.78c-7.39,0-13.39-5.99-13.39-13.39s5.99-13.39,13.39-13.39,13.39,5.99,13.39,13.39-5.99,13.39-13.39,13.39ZM361.54,126.94c0,54.17-33.93,100.4-81.69,118.63,9.59-20.39,14.96-43.16,14.96-67.18,0-78.52-57.28-143.65-132.33-155.91C182.95,8.31,207.8,0,234.6,0c70.11,0,126.94,56.83,126.94,126.94Z"/></svg>`;
    }

    const prefillCoverUrl = (collection.manualCoverUrl && !collection.manualCoverUrl.startsWith('blob:'))
      ? collection.manualCoverUrl : '';

    const entity = document.createElement('div');
    entity.id        = 'browse-collection-hdr';
    entity.className = 'lib-detail-entity';
    entity.innerHTML = `
      <div class="lib-detail-entity-art lib-col-detail-art" style="background:${colBg}">${artHtml}</div>
      <div class="lib-detail-entity-info">
        ${collection.format ? `<div class="lib-detail-entity-year"><span class="album-format-badge">${escHtml(collection.format)}</span></div>` : ''}
        <div class="lib-detail-entity-name lib-col-detail-name">${escHtml(collection.name)}</div>
        <div class="lib-detail-entity-sub">${escHtml(`${collection.artistCount || ''} artistas · ${songs.length} canciones`)}</div>
      </div>
      <button class="lib-detail-entity-more" title="${t('ctx_edit_collection')}" aria-label="${t('ctx_edit_collection')}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
      </button>
      <button class="album-entity-close-btn" title="Cerrar" aria-label="Cerrar edición">✕</button>`;

    _injectEntityBg(entity, collection.manualCoverUrl || collection.mosaicUrls?.[0] || null);

    const editPanel = document.createElement('div');
    editPanel.className = 'album-edit-panel';
    editPanel.innerHTML = `
      <div class="album-edit-actions">
        <button class="album-edit-reset-id3-btn">${t('btn_reset_id3')}</button>
        <button class="album-edit-save-btn">${t('save_btn')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_name')}</label>
        <input class="album-edit-input" data-field="name" value="${escHtml(collection.name || '')}" placeholder="${t('lbl_name')}">
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">${t('lbl_year')}</label>
        <input class="album-edit-input" data-field="year" value="${escHtml(collection.year || '')}" placeholder="${t('lbl_year_ph')}" style="max-width:80px">
        <button class="album-edit-apply-btn" data-apply="year" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>
      <div class="album-edit-row">
        <label class="album-edit-label">Cover URL</label>
        <input class="album-edit-input" data-field="coverUrl" value="${escHtml(prefillCoverUrl)}" placeholder="https://…">
        <button class="album-edit-apply-btn" data-apply="coverUrl" title="${t('lbl_apply_to_all')}">${t('lbl_apply_to_all')}</button>
      </div>`;

    const _toggleEditPanel = () => {
      const isOpen = editPanel.classList.toggle('open');
      entity.classList.toggle('album-editing', isOpen);
    };

    entity.querySelector('.album-entity-close-btn').addEventListener('click', () => {
      editPanel.classList.remove('open');
      entity.classList.remove('album-editing');
    });

    entity.querySelector('.lib-detail-entity-more').addEventListener('click', e => {
      e.stopPropagation();
      const _iPlay   = iconPlay(14);
      const _iScan   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9.5 6.5v3h-3v-3h3M11 5H5v6h6V5zm-1.5 9.5v3h-3v-3h3M11 13H5v6h6v-6zm6.5-6.5v3h-3v-3h3M19 5h-6v6h6V5zm-6 8h1.5v1.5H13V13zm1.5 1.5H16V16h-1.5v-1.5zM16 13h1.5v1.5H16V13zm-3 3h1.5v1.5H13V16zm1.5 1.5H16V19h-1.5v-1.5zM16 16h1.5v1.5H16V16zm1.5-1.5H19V16h-1.5v-1.5zm0 3H19V19h-1.5v-1.5zM22 7h-2V4h-3V2h5v5zm0 15v-5h-2v3h-3v2h5zM2 22h5v-2H4v-3H2v5zM2 2v5h2V4h3V2H2z"/></svg>`;
      const _iPin    = iconPin(14);
      const _iFolder = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;
      const _iPlus   = iconPlus(14);
      const _iEdit   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm18.71-10.8a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>`;
      _showDetailDropdown(e.currentTarget, [
        { icon: _iPlay,   label: t('ctx_play'),         action: () => App.onCollectionPlay?.(collection) },
        { icon: _iScan,   label: t('ctx_send_to_scan'), action: () => App.onSendToScan?.({id: folderId, name: collection.name}) },
        { icon: _iPin,    label: t('ctx_pin_to_home'),  action: () => App.onTogglePin?.({id: folderId, name: collection.name, type: 'folder', isFolder: true, thumbnailUrl: collection.manualCoverUrl || null, folderType: 'collection'}) },
        { icon: _iFolder, label: t('ctx_go_to_folder'), action: () => App.onAlbumGoToFolder?.({folderId, name: collection.name}) },
        { icon: _iPlus,   label: t('add_to_pl'),        action: ev => App.onAlbumShowPlaylistPicker?.(ev, {folderId, name: collection.name, _isAlbum: true}) },
        { divider: true },
        { icon: _iEdit,   label: t('ctx_edit_collection'), action: _toggleEditPanel },
      ]);
    });

    async function _getBrowseColTargets() {
      if (songs.length > 0) return songs;
      const all = await DB.getAllMeta();
      return all.filter(m => m.folderId === folderId);
    }

    editPanel.querySelectorAll('.album-edit-apply-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const field = btn.dataset.apply;
        const value = editPanel.querySelector(`[data-field="${field}"]`)?.value.trim();
        if (!value || !folderId) return;
        const orig = btn.textContent;
        btn.disabled = true; btn.textContent = '…';
        try {
          const targets = await _getBrowseColTargets();
          const nowTs   = Date.now();
          let applied   = 0;
          for (const m of targets) {
            if (field === 'coverUrl') {
              await DB.setMeta(m.id, { thumbnailUrl: value, manualAt: nowTs }).catch(() => {});
            } else {
              await DB.setMeta(m.id, { [field]: value, manualAt: nowTs }).catch(() => {});
            }
            applied++;
          }
          btn.textContent = `✓ ${applied}`;
          setTimeout(() => { btn.disabled = false; btn.textContent = orig; }, 2500);
        } catch (err) {
          console.warn('[browse col apply-all]', err);
          btn.disabled = false; btn.textContent = orig;
        }
      });
    });

    editPanel.querySelector('.album-edit-reset-id3-btn').addEventListener('click', async () => {
      const btn  = editPanel.querySelector('.album-edit-reset-id3-btn');
      const orig = btn.textContent;
      btn.disabled = true; btn.textContent = t('btn_resetting'); btn.classList.add('resetting');
      try {
        await App.onAlbumResetId3?.(folderId, songs.map(s => s.id));
        btn.classList.remove('resetting'); btn.textContent = '✓ ID3';
        setTimeout(() => {
          btn.disabled = false; btn.textContent = orig;
          editPanel.classList.remove('open');
          entity.classList.remove('album-editing');
        }, 1500);
      } catch {
        btn.disabled = false; btn.textContent = orig; btn.classList.remove('resetting');
      }
    });

    editPanel.querySelector('.album-edit-save-btn').addEventListener('click', async () => {
      const btn      = editPanel.querySelector('.album-edit-save-btn');
      const name     = editPanel.querySelector('[data-field="name"]').value.trim();
      const year     = editPanel.querySelector('[data-field="year"]').value.trim();
      const coverUrl = editPanel.querySelector('[data-field="coverUrl"]').value.trim();
      btn.disabled = true; btn.textContent = t('saving');
      try {
        await DB.saveCollection(folderId, {
          ...(name     ? { name }     : {}),
          ...(year     ? { year }     : {}),
          ...(coverUrl ? { coverUrl } : {}),
        });
        if (year) {
          const targets = await _getBrowseColTargets();
          const nowTs   = Date.now();
          await Promise.all(targets.map(m => DB.setMeta(m.id, { year, manualAt: nowTs }).catch(() => {})));
        }
        btn.textContent = t('saved_ok');
        const nameEl = entity.querySelector('.lib-col-detail-name');
        const artEl  = entity.querySelector('.lib-col-detail-art');
        if (nameEl && name)     nameEl.textContent = name;
        if (artEl && coverUrl) {
          artEl.innerHTML = `<img src="${escHtml(coverUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)">`;
        }
        // Keep local reference up-to-date for dropdown callbacks
        if (name)     collection = { ...collection, name };
        if (coverUrl) collection = { ...collection, manualCoverUrl: coverUrl };
        setTimeout(() => {
          btn.disabled = false; btn.textContent = t('save_btn');
          editPanel.classList.remove('open');
          entity.classList.remove('album-editing');
        }, 1500);
      } catch { btn.disabled = false; btn.textContent = t('save_btn'); }
    });

    container.appendChild(entity);
    container.appendChild(editPanel);

    if (typeof App !== 'undefined' && App.getMetaSuggestions) {
      const nameInput = editPanel.querySelector('[data-field="name"]');
      if (nameInput) _attachAutocomplete(nameInput, () => App.getMetaSuggestions().then(s => s.albums));
    }
  }

  /* ── Library — Playlists ─────────────────────────────────── */

  // Playlist sort state (persists between renders)
  let _plSortMode = 'recent'; // 'recent' | 'az' | 'za'

  function renderPlaylists(playlists) {
    const container = document.getElementById('lib-detail-content');
    if (!container) return;
    container.innerHTML = '';

    // ── Two-column wrapper: left = list, right = detail ──────
    const twoCol = document.createElement('div');
    twoCol.id = 'lib-pl-two-col';

    const listPane = document.createElement('div');
    listPane.id = 'lib-pl-list-pane';

    const detailPane = document.createElement('div');
    detailPane.id = 'lib-pl-detail-pane';
    // Placeholder shown until a playlist is selected
    detailPane.innerHTML = `<div class="lib-pl-detail-placeholder">
      <svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" style="opacity:.2;margin-bottom:8px"><path d="M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 16h8v-2H3v2zM17 6v8.18c-.31-.11-.65-.18-1-.18-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3V8h3V6h-5z"/></svg>
    </div>`;

    // ── Draggable resizer (desktop only) ─────────────────────
    const resizer = document.createElement('div');
    resizer.id = 'lib-pl-resizer';

    twoCol.appendChild(listPane);
    twoCol.appendChild(resizer);
    twoCol.appendChild(detailPane);
    container.appendChild(twoCol);

    // Restore saved width
    const savedW = parseInt(localStorage.getItem('savart_pl_list_w') || '0', 10);
    if (savedW > 0) listPane.style.width = savedW + 'px';

    resizer.addEventListener('pointerdown', e => {
      if (window.innerWidth < 768) return;
      e.preventDefault();
      resizer.setPointerCapture(e.pointerId);
      resizer.classList.add('dragging');
      const startX = e.clientX;
      const startW = listPane.getBoundingClientRect().width;
      const minW   = 160;
      const maxW   = Math.floor(twoCol.getBoundingClientRect().width * 0.65);

      function onMove(ev) {
        const newW = Math.min(maxW, Math.max(minW, startW + ev.clientX - startX));
        listPane.style.width = newW + 'px';
      }
      function onUp() {
        resizer.classList.remove('dragging');
        const finalW = parseInt(listPane.style.width, 10);
        if (finalW > 0) localStorage.setItem('savart_pl_list_w', finalW);
        resizer.removeEventListener('pointermove', onMove);
        resizer.removeEventListener('pointerup',   onUp);
      }
      resizer.addEventListener('pointermove', onMove);
      resizer.addEventListener('pointerup',   onUp);
    });

    // "Nueva playlist" button at the top of the list pane
    const newBtn = document.createElement('div');
    newBtn.className = 'lib-new-pl-btn';
    newBtn.innerHTML = `
      <svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
      Nueva playlist
    `;
    newBtn.addEventListener('click', () => {
      if (typeof App !== 'undefined') App._onNewPlaylist?.();
    });
    listPane.appendChild(newBtn);

    if (playlists.length === 0) return;

    // Remember for re-render on sort change
    _lastPlaylists = playlists;

    // Apply sort
    const sorted = [...playlists];
    if (_plSortMode === 'az') sorted.sort((a, b) => a.name.localeCompare(b.name));
    if (_plSortMode === 'za') sorted.sort((a, b) => b.name.localeCompare(a.name));

    sorted.forEach(pl => {
      const item = document.createElement('div');
      item.className = 'lib-pl-item';
      item.dataset.plId      = pl.id;
      item.dataset.coverUrls = JSON.stringify(pl.coverUrls || []);
      item.dataset.plName    = pl.name;
      item.dataset.searchKey = norm(pl.name);

      const thumbHtml = _buildMosaicThumb(pl.coverUrls || [], pl.name);
      const songCount = pl.songIds?.length || 0;
      const songNoun  = songCount === 1 ? t('lbl_song') : t('lbl_songs');
      const ytChip    = pl.isYouTube
        ? `<span class="yt-pl-chip" title="Playlist de YouTube"><svg width="9" height="9" viewBox="0 0 24 24" fill="white"><path d="M8 5v14l11-7z"/></svg></span>`
        : '';

      item.innerHTML = `
        <div class="lib-pl-thumb">${thumbHtml}${ytChip}</div>
        <div class="lib-pl-info">
          <div class="lib-pl-name">${escHtml(pl.name)}</div>
          <div class="lib-pl-meta">${songCount} ${songNoun}</div>
        </div>
        <button class="pl-item-more" aria-label="Más opciones" style="color:var(--text-muted);flex-shrink:0">${iconDots()}</button>
      `;

      item.addEventListener('click', (e) => {
        if (e.target.closest('.pl-item-more')) return;
        if (typeof App !== 'undefined') App.onPlaylistClick?.(pl);
      });

      item.querySelector('.pl-item-more').addEventListener('click', (e) => {
        e.stopPropagation();
        showContextMenu(e, 'playlist', pl);
      });

      listPane.appendChild(item);
    });
  }

  // Stored for sort re-render without re-fetching
  let _lastPlaylists = [];

  /** Tiny 2×2 colored mosaic for sidebar thumbnail (30×30). */
  function _buildMosaicThumb(coverUrls, name) {
    const COLORS = ['#2A3D6A','#2A4A2A','#4A2A2A','#3A2A4A','#1A3A4A','#4A3A1A'];
    const hash = [...(name||'')].reduce((a,c) => a + c.charCodeAt(0), 0);
    const cells = [0,1,2,3].map(i => {
      const url = coverUrls[i];
      const bg  = url ? `#000` : COLORS[(hash+i) % COLORS.length];
      const img = url ? `<img src="${escHtml(url)}" style="width:100%;height:100%;object-fit:cover;display:block">` : '';
      return `<div style="flex:1;background:${bg}">${img}</div>`;
    });
    return `<div style="display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;width:100%;height:100%">${cells.join('')}</div>`;
  }

  /**
   * Update a sidebar playlist card's mosaic when a background cover is resolved.
   * Reads the stored coverUrls from the DOM element, prepends the new URL,
   * and re-renders the 2×2 mosaic thumb in-place.
   * @param {string} plId  — playlist id
   * @param {string} coverUrl — newly resolved cover URL
   */
  function updatePlaylistSidebarCover(plId, coverUrl) {
    // Works for both the old sidebar items and new lib-pl-items
    const item = document.querySelector(
      `.lib-pl-item[data-pl-id="${CSS.escape(plId)}"], .lib-sidebar-item[data-pl-id="${CSS.escape(plId)}"]`
    );
    if (!item) return;
    const thumb = item.querySelector('.lib-pl-thumb, .lib-sidebar-thumb');
    if (!thumb) return;
    let covers = [];
    try { covers = JSON.parse(item.dataset.coverUrls || '[]'); } catch (_) {}
    if (!covers.includes(coverUrl)) {
      covers = [coverUrl, ...covers].slice(0, 4);
      item.dataset.coverUrls = JSON.stringify(covers);
    }
    const name = item.dataset.plName || '';
    // Preserve non-mosaic overlays (e.g. .yt-pl-chip) — innerHTML replaces everything
    const chipHtml = thumb.querySelector('.yt-pl-chip')?.outerHTML || '';
    thumb.innerHTML = _buildMosaicThumb(covers, name) + chipHtml;
  }

  /**
   * Reemplaza TODO el mosaico de una playlist de la lista de Biblioteca por la
   * lista de portadas dada (ya sin repetidas). A diferencia de
   * updatePlaylistSidebarCover (que antepone una portada) esto no puede duplicar
   * celdas: lo usa la resolución rápida en segundo plano.
   * @param {string}   plId
   * @param {string[]} coverUrls — hasta 4 URLs distintas
   */
  function setPlaylistSidebarCovers(plId, coverUrls) {
    const item = document.querySelector(
      `.lib-pl-item[data-pl-id="${CSS.escape(plId)}"], .lib-sidebar-item[data-pl-id="${CSS.escape(plId)}"]`
    );
    if (!item) return;
    const thumb = item.querySelector('.lib-pl-thumb, .lib-sidebar-thumb');
    if (!thumb) return;
    const covers = [...new Set(coverUrls || [])].slice(0, 4);
    item.dataset.coverUrls = JSON.stringify(covers);
    const chipHtml = thumb.querySelector('.yt-pl-chip')?.outerHTML || '';
    thumb.innerHTML = _buildMosaicThumb(covers, item.dataset.plName || '') + chipHtml;
  }

  /**
   * Rebuild the 2×2 mosaic on a home playlist card after background scanning
   * resolves covers that weren't available when renderHome() ran.
   * @param {string}   plId   — playlist id (matches card.dataset.plid)
   * @param {string[]} covers — up to 4 resolved cover URLs
   */
  function updatePlaylistHomeCardCovers(plId, covers) {
    const card = document.querySelector(`#screen-home .home-card[data-plid="${CSS.escape(plId)}"]`);
    if (!card) return;
    const art = card.querySelector('.home-card-art--mosaic');
    if (!art) return;
    const name = card.querySelector('.home-card-name')?.textContent || '';
    art.innerHTML = _buildPlaylistMosaic(covers, name);
  }

  /** Update the placeholder text in the library search input. */
  function setLibSearchPlaceholder(text) {
    const input = document.getElementById('lib-search-input');
    if (input) input.placeholder = text;
  }

  /**
   * Build a 2×2 mosaic thumbnail for a playlist.
   * If < 4 covers, fills with colored squares using the playlist name hash.
   */
  function _buildPlaylistMosaic(coverUrls, name) {
    const MOSAIC_COLORS = ['#2A3D6A','#2A4A2A','#4A2A2A','#3A2A4A','#1A3A4A','#4A3A1A'];
    const hash  = [...(name || '')].reduce((a, c) => a + c.charCodeAt(0), 0);
    const noteIcon = iconMusicNote(13).replace(/"/g, "'"); // single-quote for onerror attr
    // All cells share the same structure — CSS (.home-card-art--mosaic .mosaic-cell) handles
    // position:relative and flex centering so we don't need inline equivalents.
    // The note icon sits behind the img and shows through when the image fails to load.
    const cells = [0, 1, 2, 3].map(i => {
      const url = coverUrls[i];
      const bg  = MOSAIC_COLORS[(hash + i) % MOSAIC_COLORS.length];
      const img = url
        ? `<img src="${escHtml(url)}" alt="" loading="lazy" onerror="this.style.display='none'">`
        : '';
      return `<div class="mosaic-cell" style="background:${bg}">` +
        `<div style="opacity:.25;color:#fff;pointer-events:none">${noteIcon}</div>${img}</div>`;
    });
    return cells.join('');
  }

  /* ── Search results rendering ────────────────────────────── */

  /**
   * Render search results into #search-results.
   * @param {{ folders: Object[], files: Object[] }} results
   * @param {string} filter - 'all' | 'songs' | 'folders'
   */
  /**
   * Update the count badge on each search filter chip.
   * Pass null to clear all counts (e.g. while searching or on nav away).
   * @param {{ all: number, songs: number, folders: number } | null} counts
   */
  function updateSearchChipCounts(counts) {
    const isMobile = !window.matchMedia('(min-width: 768px)').matches;

    // ── Desktop: counts inside chip buttons ──────────────────
    document.querySelectorAll('.filter-chip[data-filter]').forEach(chip => {
      const badge = chip.querySelector('.chip-count');
      if (!badge) return;
      if (counts === null || isMobile) {
        badge.textContent = '';
        badge.style.display = 'none';
      } else {
        const n = counts[chip.dataset.filter] ?? 0;
        if (n > 0) {
          badge.textContent = `${n}`;
          badge.style.display = 'inline';
        } else {
          badge.textContent = '';
          badge.style.display = 'none';
        }
      }
    });

    // ── Mobile: plain count bar below chips ──────────────────
    const bar = document.getElementById('search-count-bar');
    if (!bar) return;
    if (counts === null || !isMobile) {
      bar.textContent = '';
      bar.style.display = 'none';
    } else {
      const nSongs   = counts.songs   ?? 0;
      const nFolders = counts.folders ?? 0;
      if (nSongs === 0 && nFolders === 0) {
        bar.textContent = '';
        bar.style.display = 'none';
      } else {
        const parts = [];
        if (nSongs   > 0) parts.push(`${nSongs} ${nSongs   === 1 ? t('lbl_song') : t('lbl_songs')}`);
        if (nFolders > 0) parts.push(`${nFolders} ${nFolders === 1 ? t('lbl_folder_s') : t('lbl_folders_s')}`);
        bar.textContent = parts.join(' · ');
        bar.style.display = 'block';
      }
    }
  }

  function renderSearchResults(results, filter = 'all') {
    const container = document.getElementById('search-results');
    if (!container) return;
    container.innerHTML = '';

    // Soundrop results are separate — they don't mix with Drive results
    if (filter === 'soundrop') {
      const sdTracks = results.soundrop || [];
      updateSearchChipCounts({ all: sdTracks.length, songs: 0, folders: 0, soundrop: sdTracks.length });
      const playBtn = document.getElementById('btn-play-search-results');
      if (playBtn) playBtn.style.display = 'none';
      if (sdTracks.length === 0) {
        container.innerHTML = `<div class="empty-state"><p>${t('no_results')}</p></div>`;
        return;
      }
      const label = document.createElement('div');
      label.className = 'section-label';
      label.textContent = 'Soundrop';
      container.appendChild(label);
      sdTracks.forEach(f => container.appendChild(_buildSongRow(f)));
      return;
    }

    const nFolders = (results.folders || []).length;
    const nFiles   = (results.files   || []).length;
    updateSearchChipCounts({ all: nFolders + nFiles, songs: nFiles, folders: nFolders });

    // Show "Play results" button only when there are song results
    const playBtn = document.getElementById('btn-play-search-results');
    if (playBtn) playBtn.style.display = nFiles > 0 ? 'inline-flex' : 'none';

    const folders = (filter === 'songs') ? [] : (results.folders || []);
    const files   = (filter === 'folders') ? [] : (results.files || []);

    if (folders.length === 0 && files.length === 0) {
      container.innerHTML = `<div class="empty-state"><p>${t('no_results')}</p></div>`;
      return;
    }

    if (folders.length > 0) {
      const label = document.createElement('div');
      label.className = 'section-label';
      label.textContent = t('folders');
      container.appendChild(label);
      folders.forEach(f => container.appendChild(_buildFolderRow(f)));
    }

    if (files.length > 0) {
      const label = document.createElement('div');
      label.className = 'section-label';
      label.textContent = t('songs');
      container.appendChild(label);
      files.forEach(f => container.appendChild(_buildSongRow(f)));
    }
  }

  /* ── Utils ───────────────────────────────────────────────── */

  /**
   * Attach an autocomplete dropdown to an <input> element.
   *
   * @param {HTMLInputElement} input    — the field to enhance
   * @param {() => Promise<string[]>}  getSuggestions — async fn returning the full list
   * @param {Object} [opts]
   * @param {number} [opts.maxItems=8] — max suggestions shown at once
   */
  function _attachAutocomplete(input, getSuggestions, { maxItems = 8 } = {}) {
    // Wrap the input so the dropdown can be position:absolute inside it
    const wrap = document.createElement('div');
    wrap.className = 'ac-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    const drop = document.createElement('div');
    drop.className = 'ac-dropdown';
    drop.style.display = 'none';
    wrap.appendChild(drop);

    let _allItems  = [];
    let _activeIdx = -1;

    const _hide = () => {
      drop.style.display = 'none';
      drop.innerHTML     = '';
      _activeIdx         = -1;
    };

    const _setActive = (idx) => {
      const items = drop.querySelectorAll('.ac-item');
      items.forEach((el, i) => el.classList.toggle('ac-active', i === idx));
      _activeIdx = idx;
      if (items[idx]) items[idx].scrollIntoView({ block: 'nearest' });
    };

    const _select = (value) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      _hide();
      input.focus();
    };

    const _show = (query) => {
      const q = query.trim().toLowerCase();
      if (!q) { _hide(); return; }

      // Filter: prioritise starts-with, then contains
      const starts   = _allItems.filter(s => s.toLowerCase().startsWith(q));
      const contains = _allItems.filter(s => !s.toLowerCase().startsWith(q) && s.toLowerCase().includes(q));
      const matches  = [...starts, ...contains].slice(0, maxItems);

      if (!matches.length) { _hide(); return; }

      drop.innerHTML = '';
      _activeIdx     = -1;

      matches.forEach(item => {
        const el = document.createElement('div');
        el.className = 'ac-item';
        // Bold the matched portion
        const lo  = item.toLowerCase();
        const idx = lo.indexOf(q);
        if (idx >= 0) {
          el.innerHTML =
            escHtml(item.slice(0, idx)) +
            `<em>${escHtml(item.slice(idx, idx + q.length))}</em>` +
            escHtml(item.slice(idx + q.length));
        } else {
          el.textContent = item;
        }
        el.addEventListener('mousedown', e => { e.preventDefault(); _select(item); });
        drop.appendChild(el);
      });

      drop.style.display = 'block';
    };

    // Lazy-load suggestions the first time the input is focused
    let _loaded = false;
    input.addEventListener('focus', async () => {
      if (!_loaded) {
        _allItems = await getSuggestions().catch(() => []);
        _loaded   = true;
      }
      _show(input.value);
    });

    input.addEventListener('input', () => _show(input.value));

    input.addEventListener('keydown', e => {
      if (drop.style.display === 'none') return;
      const items = drop.querySelectorAll('.ac-item');
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        _setActive(Math.min(_activeIdx + 1, items.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        _setActive(Math.max(_activeIdx - 1, -1));
      } else if (e.key === 'Enter' && _activeIdx >= 0) {
        e.preventDefault();
        _select(items[_activeIdx].textContent.replace(/\n/g, '').trim());
      } else if (e.key === 'Escape') {
        _hide();
      }
    });

    // Close when clicking outside — registro compartido (ver _acRegistry).
    // Antes: cada llamada añadía un listener permanente en document que retenía
    // el árbol DOM desconectado tras el siguiente render (fuga de memoria: cientos
    // de listeners en sesiones largas navegando álbumes).
    _acRegistry.add({ wrap, hide: _hide });
  }

  /* Registro global de autocompletes activos: UN solo listener en document.
     Las entradas cuyo wrap ya no está en el DOM se purgan automáticamente,
     liberando sus closures para el GC. */
  const _acRegistry = new Set();
  document.addEventListener('mousedown', (e) => {
    if (!_acRegistry.size) return;
    for (const entry of _acRegistry) {
      if (!entry.wrap.isConnected) { _acRegistry.delete(entry); continue; }
      if (!entry.wrap.contains(e.target)) entry.hide();
    }
  }, true);

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * Set text on a player title element.
   * If the text overflows the container, injects a <span class="marquee-inner">
   * that pans left/right like an LED sign.  Clears any previous marquee state.
   *
   * Measurement strategy:
   *   overflow = hidden on the container blocks scrollWidth in some engines.
   *   We temporarily lift overflow, read span.offsetWidth vs el.clientWidth,
   *   then restore — one synchronous layout thrash that is invisible to the user.
   *
   * CSS vars set on el:
   *   --mo      negative translateX offset (e.g. "-134px")
   *   --mo-dur  animation cycle duration (proportional to overflow, 6–20s)
   *
   * @param {HTMLElement} el   — the overflow:hidden title container
   * @param {string}      text — display text
   */
  function _applyMarquee(el, text) {
    if (!el) return;

    // Clear previous marquee state and restore ellipsis fallback
    el.innerHTML = '';
    el.style.removeProperty('--mo');
    el.style.removeProperty('--mo-dur');
    el.style.removeProperty('text-overflow');

    const span = document.createElement('span');
    span.textContent = text;
    el.appendChild(span);

    let retries = 0;
    function measure() {
      if (!el.isConnected) return;

      const containerW = el.getBoundingClientRect().width;

      if (containerW === 0 && retries < 15) {
        retries++;
        requestAnimationFrame(measure);
        return;
      }

      // ── Measure true text width ────────────────────────────────────────────
      // Chrome Android clips inline element widths to the overflow:hidden parent,
      // so span.getBoundingClientRect().width == containerW and overflow is
      // always 0. Fix: temporarily promote the span to display:inline-block,
      // which gives it a self-determined box that is NOT clipped by the parent.
      // We leave display:inline-block in place if the marquee fires (marquee-inner
      // sets it anyway); otherwise we clear it.
      span.style.display = 'inline-block';
      const textW = span.getBoundingClientRect().width;

      const overflow = Math.round(textW - containerW);

      if (overflow > 4) {
        const scrollSecs = Math.ceil(overflow / 55);
        // 18% start-pause + 54% scroll + 18% end-pause + 10% snap-back
        const total = Math.min(Math.max(Math.round(scrollSecs / 0.54), 6), 20);
        span.className = 'marquee-inner'; // display:inline-block + white-space:nowrap
        el.style.textOverflow = 'clip';
        el.style.setProperty('--mo',     `-${overflow}px`);
        el.style.setProperty('--mo-dur', `${total}s`);
        // Force animation via inline style — overrides any @media (prefers-reduced-motion)
        // rule that sets animation:none, and overrides any compositing issue on Chrome Android.
        span.style.animation = `marquee-pan ${total}s ease-in-out 0.8s infinite`;
      } else {
        // Text fits — revert temporary inline-block
        span.style.display = '';
      }

    }

    // Two rAFs: first lets the browser apply any pending display/class changes,
    // second reads layout from the now-rendered element.
    requestAnimationFrame(() => requestAnimationFrame(measure));
  }

  /* ── Loading wave overlay ───────────────────────────────── */

  const _WAVE_HTML = `<div class="savart-loading-overlay" aria-hidden="true">
    <div class="savart-wave-wrap">
      <svg class="savart-wave-svg" viewBox="0 0 120 32" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M0 16 C5 8,15 8,20 16 C25 24,35 24,40 16 M40 16 C45 8,55 8,60 16 C65 24,75 24,80 16 M80 16 C85 8,95 8,100 16 C105 24,115 24,120 16"
              stroke="#4A88F5" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </div>
  </div>`;

  function setPlayerLoading(loading) {
    [
      document.querySelector('#mini-player .mini-thumb'),
      document.getElementById('pexp-art'),
    ].forEach(el => {
      if (!el) return;
      el.querySelector('.savart-loading-overlay')?.remove();
      if (loading) el.insertAdjacentHTML('beforeend', _WAVE_HTML);
    });
  }

  /**
   * Set heart/favorite button state on both mini-player and expanded player.
   * @param {boolean} active
   */
  function setHeartActive(active) {
    document.getElementById('btn-pexp-fav')?.classList.toggle('active', active);
    document.getElementById('btn-mini-star')?.classList.toggle('active', active);
  }

  /* ── Expose ─────────────────────────────────────────────── */
  return {
    // Navigation
    showView,
    getCurrentView,
    // Feedback
    showToast,
    showTokenBanner,
    hideTokenBanner,
    // Mini-player
    setPlayerLoading,
    setHeartActive,
    updateMiniPlayer,
    updateProgress,
    updateRadioSeekButtons,
    // Expanded player
    setExpandedPlayerVisible,
    isExpandedPlayerVisible,
    updateExpandedPlayer,
    updateExpandedPlayerProgress,
    setSeekDragging,
    previewSeek,
    previewRadioSeek,
    renderRadioRecordings,
    // Queue panel
    showQueuePanel,
    isQueuePanelVisible,
    renderQueuePanel,
    // Home
    renderHome,
    // Radio
    renderRadioList,
    // History
    renderHistory,
    // Browse
    renderBreadcrumb,
    renderFolderContents,
    updateBrowseFolderChip,
    updateBrowseHeaderChip,
    markBrowseSongScanning,
    updateBrowseSongMeta,
    updateBrowseSongThumb,
    updateBrowseSongDuration,
    updateLibrarySongDuration,
    setActiveSongRow,
    showLoading,
    // Library
    renderStarredSongs,
    renderPlaylistDetail,
    renderArtists,
    appendArtists,
    renderLibraryAlbums,
    appendAlbums,
    renderLibraryArtistDetail,
    renderLibraryAlbumDetail,
    renderCollections,
    renderLibraryCollectionDetail,
    renderBrowseAlbumHeader,
    renderBrowseCollectionHeader,
    renderPlaylists,
    updatePlaylistSidebarCover,
    setPlaylistSidebarCovers,
    updatePlaylistHomeCardCovers,
    setLibSearchPlaceholder,
    // Search
    renderSearchResults,
    markSdTrackBlocked,
    invalidateHomeRender,
    updateSearchChipCounts,
    // Context menu
    showContextMenu,
    hideContextMenu,
    openSongEditModal,
    // Playlist picker
    showPlaylistPicker,
    hidePlaylistPicker,
    // Language
    setLanguage,
    getLanguage,
    t,
    // Icons (available for use in index.html and other modules)
    iconPlay, iconPause, iconPrev, iconNext,
    iconFolder, iconMusicNote, iconHome, iconSearch, iconLibrary, iconSettings,
    iconChevronRight, iconDots, iconStar, iconPin, iconPlus, iconGoogle, iconRadio,
    // Utils
    escHtml,
  };
})();
