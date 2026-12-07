#!/bin/bash
# Synthetic 8-second test clips covering the codec/container/HDR/audio matrix (no real media needed).
set -euo pipefail
M="$1"; mkdir -p "$M"; cd "$M"
q=(-hide_banner -loglevel error -y)
V=(-f lavfi -i testsrc2=size=1920x1080:rate=24 -t 8)
A2=(-f lavfi -i sine=frequency=440:sample_rate=48000 -t 8)
join() { echo "[1:a]asplit=$1$(for i in $(seq 1 "$1"); do printf '[s%d]' "$i"; done);$(for i in $(seq 1 "$1"); do printf '[s%d]' "$i"; done)join=inputs=$1:channel_layout=$2[a]"; }
A6=(-f lavfi -i sine=f=300:r=48000 -t 8 -filter_complex "$(join 6 5.1)" -map 0:v -map "[a]")
A8=(-f lavfi -i sine=f=300:r=48000 -t 8 -filter_complex "$(join 8 7.1)" -map 0:v -map "[a]")
HDR=(-pix_fmt yuv420p10le -color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc)

ffmpeg "${q[@]}" "${V[@]}" "${A2[@]}" -c:v libx264 -profile:v high -preset veryfast -pix_fmt yuv420p -c:a aac -b:a 160k -movflags +faststart h264_aac.mp4
ffmpeg "${q[@]}" "${V[@]}" "${A6[@]}" -c:v libx265 -preset ultrafast "${HDR[@]}" -x265-params "hdr10=1:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400:log-level=error" -tag:v hvc1 -c:a eac3 -b:a 640k -movflags +faststart hevc10_hdr10_eac3_51.mp4
ffmpeg "${q[@]}" -f lavfi -i testsrc2=size=3840x2160:rate=24 -t 8 "${A2[@]}" -c:v libx265 -preset ultrafast -b:v 25M "${HDR[@]}" -x265-params "hdr10=1:log-level=error" -tag:v hvc1 -c:a aac -movflags +faststart hevc10_hdr10_2160.mp4
ffmpeg "${q[@]}" "${V[@]}" "${A2[@]}" -c:v libsvtav1 -preset 10 -pix_fmt yuv420p10le -svtav1-params loglevel=0 -c:a aac -movflags +faststart av1_10bit.mp4
ffmpeg "${q[@]}" "${V[@]}" "${A2[@]}" -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -b:v 2M -c:a libopus vp9_opus.webm
ffmpeg "${q[@]}" "${V[@]}" "${A6[@]}" -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a ac3 -b:a 448k h264_ac3_51.mkv
ffmpeg "${q[@]}" "${V[@]}" "${A6[@]}" -c:v libx264 -preset veryfast -pix_fmt yuv420p -strict -2 -c:a dca -b:a 768k h264_dts_51.mkv
ffmpeg "${q[@]}" "${V[@]}" "${A8[@]}" -c:v libx265 -preset ultrafast "${HDR[@]}" -x265-params log-level=error -tag:v hvc1 -strict -2 -c:a truehd hevc10_truehd_71.mkv
printf 'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nSubtitle test line\n' > subs.vtt
for f in *.mp4 *.mkv *.webm; do echo "$f: $(ffprobe -v error -show_entries stream=codec_name,profile,pix_fmt,channels,color_transfer -of csv=p=0 "$f" | tr '\n' ' ')"; done
