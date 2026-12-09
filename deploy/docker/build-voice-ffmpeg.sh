#!/bin/sh
set -eu

archive=$1
prefix=/opt/linksense/ffmpeg
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -xJf "$archive" -C "$work" --strip-components=1
cd "$work"

# Cover the audio tags of the voice adapter's demuxers, including legacy
# QuickTime/WAV variants. The PCM and ADPCM families include their tag variants.
decoders='aac,aac_fixed,aac_latm,ac3,ac3_fixed,acelp_kelvin,adpcm_*,alac,als,amrnb,amrwb,apac,atrac1,atrac3,atrac3al,atrac3p,atrac3pal,atrac9'
decoders=$decoders,cook,dca,dfpwm,dvaudio,eac3,evrc,flac,ftr,g723_1,g728,g729,gsm,gsm_ms,iac,ilbc,imc,mace3,mace6,metasound,misc4,mlp
decoders="$decoders,mp1,mp1float,mp2,mp2float,mp3,mp3adu,mp3adufloat,mp3float,mp3on4,mp3on4float,msnsiren,nellymoser,on2avc,opus,pcm_*"
decoders=$decoders,qcelp,qdm2,qdmc,ra_144,ra_288,sipr,speex,truehd,truespeech,tta,vorbis,wavpack,wmalossless,wmapro,wmav1,wmav2,wmavoice,xan_dpcm,xma1,xma2
./configure \
  --prefix="$prefix" --disable-static --enable-shared --enable-rpath \
  --disable-autodetect --disable-doc --disable-debug --enable-small \
  --disable-network --disable-everything --disable-avdevice --disable-ffplay \
  --enable-bzlib --enable-zlib --enable-iconv \
  --enable-protocol=file \
  --enable-demuxer=aac,matroska,mov,mp3,ogg,wav \
  --enable-parser=aac,aac_latm,ac3,dca,dvaudio,flac,mlp,mpegaudio,opus,vorbis \
  --enable-decoder="$decoders" \
  --enable-encoder=pcm_s16le --enable-muxer=wav --enable-filter=aresample
make -j "$(nproc)" ffmpeg ffprobe
make install-progs install-libs
rm -rf "$prefix/lib/pkgconfig"
"$prefix/bin/ffmpeg" -L | grep -F 'Lesser General Public License'
"$prefix/bin/ffprobe" -version

# The corresponding source and the exact build recipe travel with the binaries.
sources="$prefix/share/ffmpeg"
install -d "$sources"
install -m 0444 "$archive" "$sources/ffmpeg.tar.xz"
install -m 0444 COPYING.LGPLv2.1 LICENSE.md RELEASE "$0" "$sources/"
