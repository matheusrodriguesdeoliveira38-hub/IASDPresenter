<template>
  <div class="w-100 h-100 bg-black d-flex align-center justify-center">
    <iframe
      v-if="isYouTube && youtubeEmbedUrl"
      :key="'iframe:' + playbackSession"
      ref="popupYouTube"
      class="external-youtube-frame"
      :src="youtubeEmbedUrl"
      :title="mediaTitle"
      allow="autoplay; encrypted-media; picture-in-picture"
      allowfullscreen
      referrerpolicy="strict-origin-when-cross-origin"
      @load="onYouTubeLoad"
    />
    <webview
      v-else-if="isWebLink && isElectron"
      :key="'webview:' + playbackSession"
      class="external-web-frame"

      :src="rawFilePath"
      webpreferences="contextIsolation=yes, sandbox=yes"
    />
    <iframe
      v-else-if="isWebLink"
      :key="'web:' + playbackSession"
      class="external-web-frame"
      :src="rawFilePath"
      :title="mediaTitle"
      allow="autoplay; fullscreen"
      referrerpolicy="strict-origin-when-cross-origin"
    />
    <video
      v-else-if="isVideo && filePath"
      :key="'video:' + playbackSession"
      ref="popupVideo"
      class="w-100 h-100"
      style="object-fit: contain;"
      :src="filePath"
      preload="auto"
      muted
      playsinline
      disablepictureinpicture
      @canplay="onCanPlay"
      @ended="onEnded"
      @error="onError"
    />
    <iframe
      v-else-if="isDocument && filePath"
      :key="documentFrameKey"
      class="external-document-frame"
      :src="documentUrl"
      :title="mediaTitle"
    />
    <div
      v-else-if="isPresentation && filePath"
      class="d-flex flex-column align-center justify-center text-white px-8 text-center"
      style="gap: 16px; max-width: 560px;"
    >
      <v-icon size="80" color="white" style="opacity: 0.7;">
        mdi-file-powerpoint-box
      </v-icon>
      <div class="text-h6 font-weight-medium">
        {{ mediaTitle }}
      </div>
      <div class="text-body-2" style="opacity: 0.75;">
        PowerPoint nao possui visualizador nativo embutido neste runtime. Exporte para PDF para projetar dentro do IASDPresenter.
      </div>
    </div>
    <div v-else />
  </div>
</template>

<script lang="ts">
import manifest from "../manifest.json";
import { getFileExtension, isVideoFile, isWebUrl } from "@/helpers/ExternalMedia";
import { getYouTubeEmbedUrl, isYouTubeUrl, YOUTUBE_PLAYER_ORIGIN } from "@/helpers/YouTube";

export default {
  name: "PopupExternalMediaPage",
  data() {
    return {
      youtubeHandshakeTimer: null,
      youtubeReady: false,

      hasSyncedInitialTime: false,
      popupYouTubeCurrentTime: 0,
      lastYouTubeSyncAt: 0,
      youtubeSampleAt: 0,
    };
  },
  computed: {
    module_id() {
      return manifest.id;
    },
    module() {
      return this.$modules.get(this.module_id);
    },
    playbackSession() {
      return `${this.rawFilePath  }:${  this.$appdata.get("modules.external_media.config.session_id") || ""}`;
    },
    rawFilePath() {
      return this.$appdata.get("modules.external_media.filePath") || "";
    },
    filePath() {
      if (!this.rawFilePath) return "";
      if (window.electronAPI) {
        return this.$localFile.toLocalAppUrl(this.rawFilePath);
      }
      return this.rawFilePath;
    },
    mediaTitle() {
      return this.$appdata.get("modules.external_media.title") || "Mídia Externa";
    },
    fileExtension() {
      return getFileExtension(this.rawFilePath);
    },
    isYouTube() {
      return isYouTubeUrl(this.rawFilePath);
    },
    isElectron() {
      return window.electronAPI?.isElectron === true;
    },
    isWebLink() {
      return isWebUrl(this.rawFilePath) && !this.isYouTube;
    },
    youtubeEmbedUrl() {
      return getYouTubeEmbedUrl(this.rawFilePath, { startSeconds: 0, autoplay: true, muted: true });
    },
    isVideo() {
      return isVideoFile(this.rawFilePath);
    },
    isDocument() {
      return this.fileExtension === "pdf";
    },
    isPresentation() {
      return ["ppt", "pptx"].includes(this.fileExtension);
    },
    documentPage() {
      return this.$appdata.get("modules.external_media.config.document_page") || 1;
    },
    documentUrl() {
      if (!this.filePath) return "";
      if (!this.isDocument) return this.filePath;
      return `${this.filePath}#toolbar=0&navpanes=0&scrollbar=0&page=${this.documentPage}`;
    },
    documentFrameKey() {
      return `${this.playbackSession}:${this.documentPage}`;
    },
    isPaused() {
      return this.$appdata.get("modules.external_media.config.is_paused");
    },
    currentTime() {
      return this.$appdata.get("modules.external_media.config.current_time");
    },
    playbackUpdatedAt() {
      return this.$appdata.get("modules.external_media.config.playback_updated_at") || 0;
    },
    isWebOutput() {
      return new URLSearchParams(window.location.hash.split("?")[1] || "").get("webOutput") === "1";
    },
    isBuffering() {
      return this.$appdata.get("modules.external_media.config.is_buffering") === true;
    },
    requestAction() {
      return this.$appdata.get("modules.external_media.config.request_action");
    },
  },
  watch: {
    playbackSession() {
      this.youtubeReady = false;
      clearInterval(this.youtubeHandshakeTimer);
      this.hasSyncedInitialTime = false;
      this.popupYouTubeCurrentTime = 0;
      this.lastYouTubeSyncAt = 0;
      this.youtubeSampleAt = 0;

    },
    // Buffering changes often during YouTube startup. Seeking on each change
    // restarts the follower's loading and can leave it on a black frame.
    isBuffering() { this.syncPlaybackPosition(!this.isYouTube); },
    requestAction(req) {
      if (!req) return;
      if (req.action === "seek") {
        const duration = this.$appdata.get("modules.external_media.config.duration") || 0;
        if (this.isYouTube && duration) {
          this.sendYouTubeCommand("seekTo", [(duration * req.value) / 100, true]);
          return;
        }
        const video = this.$refs.popupVideo;
        if (video && duration) {
          video.currentTime = (duration * req.value) / 100;
        }
      }
    },
    isPaused() {
      this.$nextTick(() => this.syncPlaybackPosition(true));
    },
    playbackUpdatedAt() {
      this.$nextTick(() => this.syncPlaybackPosition());
    },
  },
  mounted() {
    window.addEventListener("message", this.handleYouTubeMessage);
    this.$nextTick(() => this.syncPlaybackPosition(true));
  },
  beforeUnmount() {
    clearInterval(this.youtubeHandshakeTimer);
    window.removeEventListener("message", this.handleYouTubeMessage);
  },
  methods: {
    onYouTubeLoad() {
      clearInterval(this.youtubeHandshakeTimer);
      this.youtubeReady = false;
      const frame = this.$refs.popupYouTube;
      if (!this.isYouTube || !frame?.contentWindow) return;
      let attempts = 0;
      const listen = () => {
        if (this.youtubeReady || ++attempts > 60) {
          clearInterval(this.youtubeHandshakeTimer);
          return;
        }
        frame.contentWindow.postMessage(JSON.stringify({ event: "listening", id: "popupYouTube" }), YOUTUBE_PLAYER_ORIGIN);
      };
      this.youtubeHandshakeTimer = setInterval(listen, 500);
      listen();
    },
    initializeYouTubePlayer() {
      if (this.youtubeReady) return;
      this.youtubeReady = true;
      clearInterval(this.youtubeHandshakeTimer);
      this.sendYouTubeCommand("addEventListener", ["onStateChange"]);
      this.sendYouTubeCommand("addEventListener", ["onApiChange"]);
      this.sendYouTubeCommand("unloadModule", ["captions"]);
      this.sendYouTubeCommand("mute");
      this.sendYouTubeCommand(this.isPaused || this.isBuffering ? "pauseVideo" : "playVideo");
    },
    sendYouTubeCommand(func, args = []) {
      const frame = this.$refs.popupYouTube;
      if (!frame?.contentWindow) return;
      frame.contentWindow.postMessage(JSON.stringify({
        event: "command",
        func,
        args,
      }), YOUTUBE_PLAYER_ORIGIN);
    },
    handleYouTubeMessage(event) {
      if (!this.isYouTube || event.source !== this.$refs.popupYouTube?.contentWindow || event.origin !== YOUTUBE_PLAYER_ORIGIN) return;
      let payload = event.data;
      if (typeof payload === "string") {
        try {
          payload = JSON.parse(payload);
        } catch {
          return;
        }
      }
      if (payload?.event === "onReady") { this.initializeYouTubePlayer(); return; }
      if (payload?.event === "onApiChange") { this.sendYouTubeCommand("unloadModule", ["captions"]); return; }
      if (["initialDelivery", "infoDelivery"].includes(payload?.event) && payload.info) {
        this.initializeYouTubePlayer();
      }
      if (payload?.event === "infoDelivery" && typeof payload.info?.currentTime === "number") {
        const hasFirstSample = this.youtubeSampleAt === 0;
        this.popupYouTubeCurrentTime = payload.info.currentTime;
        this.youtubeSampleAt = Date.now();
        if (hasFirstSample) this.syncPlaybackPosition(true);
      }
    },
    onCanPlay() {
      this.syncPlaybackPosition(!this.hasSyncedInitialTime);
      this.hasSyncedInitialTime = true;
    },
    playProjectedVideo() {
      const video = this.$refs.popupVideo;
      if (!video || this.isPaused || this.isBuffering) return;
      video.play().catch((err) => {
        console.warn("Erro ao iniciar midia no popup:", err);
      });
    },
    getSynchronizedTargetTime() {
      let target = Number(this.currentTime || 0);
      const updatedAt = Number(this.playbackUpdatedAt || 0);
      if (!this.isPaused && !this.isBuffering && updatedAt > 0) {
        target += Math.min(500, Math.max(0, Date.now() - updatedAt)) / 1000;
      }
      if (this.isWebOutput && !this.isPaused && !this.isBuffering) target += 0.12;
      const duration = Number(this.$appdata.get("modules.external_media.config.duration") || 0);
      return duration > 0 ? Math.min(target, Math.max(0, duration - 0.05)) : Math.max(0, target);
    },
    syncPlaybackPosition(force = false) {
      const target = this.getSynchronizedTargetTime();
      if (this.isYouTube) {
        if (!this.youtubeReady) return;
        this.sendYouTubeCommand(this.isPaused || this.isBuffering ? "pauseVideo" : "playVideo");
        const elapsed = !this.isPaused && !this.isBuffering ? Math.min(500, Math.max(0, Date.now() - this.youtubeSampleAt)) / 1000 : 0;
        const drift = target - (Number(this.popupYouTubeCurrentTime || 0) + elapsed);
        const now = Date.now();
        // A follower loads independently. Repeated seeks before its first time
        // sample (or while buffering) can keep YouTube from rendering a frame.
        if ((force && this.youtubeSampleAt > 0) || (!this.isBuffering && this.youtubeSampleAt > 0
          && Math.abs(drift) > 1.5 && now - this.lastYouTubeSyncAt > 2000)) {
          this.lastYouTubeSyncAt = now;
          this.sendYouTubeCommand("seekTo", [target, true]);
        }
        return;
      }

      const video = this.$refs.popupVideo;
      if (!video || !Number.isFinite(video.currentTime)) return;
      if (this.isPaused || this.isBuffering) video.pause();
      else if (video.paused) this.playProjectedVideo();
      const drift = target - video.currentTime;
      if (force || Math.abs(drift) > 0.18) {
        video.currentTime = target;
      }
    },
    onEnded() {
      // Playback state is owned by the operator, never by a follower window.
    },
    onError(event) {
      const el = event.target;
      const error = el?.error;
      if (error) {
        console.warn("Erro na mídia do popup:", error.message || error.code);
      }
    },
  },
};
</script>

<style scoped>
.external-document-frame {
  width: 100%;
  height: 100%;
  border: 0;
  background: #111;
}

.external-youtube-frame {
  width: 100%;
  height: 100%;
  border: 0;
  background: #000;
  pointer-events: none;
}

.external-web-frame {
  display: flex;
  width: 100%;
  height: 100%;
  border: 0;
  background: #fff;
}
</style>
