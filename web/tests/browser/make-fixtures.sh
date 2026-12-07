#!/bin/sh
# Synthetic media only. Requires ffmpeg with libx264 and AAC.
set -eu
cd "$(dirname "$0")"
mkdir -p fixtures
cd fixtures
mkdir -p __playback_test__
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i testsrc2=size=320x180:rate=24 \
  -f lavfi -i sine=frequency=440 -t 36 \
  -c:v libx264 -preset ultrafast -g 48 -c:a aac -shortest \
  -hls_segment_filename __playback_test__/movie%d.ts \
  -f hls -hls_time 2 -hls_playlist_type vod __playback_test__/movie.m3u8
ffmpeg -hide_banner -loglevel error -y -f lavfi -i testsrc2=size=320x180:rate=24 -t 36 \
  -c:v libx264 -preset ultrafast -g 48 -an -hls_segment_filename __playback_test__/video%d.ts \
  -f hls -hls_time 2 -hls_playlist_type vod __playback_test__/video.m3u8
for lang in en fr; do
  ffmpeg -hide_banner -loglevel error -y -f lavfi -i sine=frequency=660 -t 36 \
    -c:a aac -hls_segment_filename "__playback_test__/$lang%d.ts" \
    -f hls -hls_time 2 -hls_playlist_type vod "__playback_test__/$lang.m3u8"
done
cat > __playback_test__/multi.m3u8 <<'PLAYLIST'
#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="en.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="French",LANGUAGE="fr",DEFAULT=NO,AUTOSELECT=YES,URI="fr.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="avc1.42c00c,mp4a.40.2",AUDIO="audio"
video.m3u8
PLAYLIST

ffmpeg -hide_banner -loglevel error -y -i __playback_test__/movie.m3u8 \
  -c copy -movflags +faststart __playback_test__/native.mp4
