//! Opus decoder for Symphonia 0.5 (which ships none), backed by the pure-Rust `opus-decoder` crate.
//! YouTube's WebM/Opus streams (itag 251, 774) demux via Symphonia's mkv reader and decode here.

use opus_decoder::OpusDecoder;
use symphonia::core::audio::{AsAudioBufferRef, AudioBuffer, AudioBufferRef, Channels, Signal, SignalSpec};
use symphonia::core::codecs::{
    CodecDescriptor, CodecParameters, Decoder, DecoderOptions, FinalizeResult, CODEC_TYPE_OPUS,
};
use symphonia::core::errors::{decode_error, unsupported_error, Result};
use symphonia::core::formats::Packet;

const OPUS_RATE: u32 = 48_000;
/// 120 ms, the longest Opus frame, per channel at 48 kHz.
const MAX_FRAME: usize = 5760;

pub struct OpusSymphoniaDecoder {
    params: CodecParameters,
    dec: OpusDecoder,
    channels: usize,
    pcm: Vec<f32>,
    buf: AudioBuffer<f32>,
    /// Encoder delay (from OpusHead) still to be dropped from the start of the stream.
    skip: usize,
}

impl OpusSymphoniaDecoder {
    fn spec(channels: usize) -> SignalSpec {
        let layout = if channels == 1 {
            Channels::FRONT_LEFT
        } else {
            Channels::FRONT_LEFT | Channels::FRONT_RIGHT
        };
        SignalSpec::new(OPUS_RATE, layout)
    }
}

impl Decoder for OpusSymphoniaDecoder {
    fn try_new(params: &CodecParameters, _: &DecoderOptions) -> Result<Self> {
        let head = params.extra_data.as_deref().unwrap_or(&[]);
        // shortcut: stereo/mono only; >2-channel (multistream) Opus is unsupported, YouTube never serves it.
        let channels = match head.get(9).copied().map(usize::from).or(params.channels.map(|c| c.count())) {
            Some(n @ (1 | 2)) => n,
            _ => return unsupported_error("opus: only mono/stereo supported"),
        };
        let skip = head.get(10..12).map_or(0, |b| u16::from_le_bytes([b[0], b[1]]) as usize);
        let dec = OpusDecoder::new(OPUS_RATE, channels)
            .or_else(|_| unsupported_error("opus: decoder init failed"))?;
        let mut params = params.clone();
        params.with_sample_rate(OPUS_RATE);
        Ok(Self {
            params,
            dec,
            channels,
            pcm: vec![0.0; MAX_FRAME * channels],
            buf: AudioBuffer::new(MAX_FRAME as u64, Self::spec(channels)),
            skip,
        })
    }

    fn supported_codecs() -> &'static [CodecDescriptor] {
        &[CodecDescriptor {
            codec: CODEC_TYPE_OPUS,
            short_name: "opus",
            long_name: "Opus",
            inst_func: |p, o| Ok(Box::new(OpusSymphoniaDecoder::try_new(p, o)?)),
        }]
    }

    fn reset(&mut self) {
        self.dec.reset();
        self.skip = 0; // post-seek: the pre-skip only applies to the stream start
    }

    fn codec_params(&self) -> &CodecParameters {
        &self.params
    }

    fn decode(&mut self, packet: &Packet) -> Result<AudioBufferRef<'_>> {
        self.buf.clear();
        let n = match self.dec.decode_float(packet.buf(), &mut self.pcm, false) {
            Ok(n) => n,
            Err(_) => return decode_error("opus: corrupt packet"),
        };
        let skip = self.skip.min(n);
        self.skip -= skip;
        self.buf.render_reserved(Some(n - skip));
        for ch in 0..self.channels {
            let out = self.buf.chan_mut(ch);
            for (i, o) in out.iter_mut().enumerate() {
                *o = self.pcm[(i + skip) * self.channels + ch];
            }
        }
        Ok(self.buf.as_audio_buffer_ref())
    }

    fn finalize(&mut self) -> FinalizeResult {
        FinalizeResult::default()
    }

    fn last_decoded(&self) -> AudioBufferRef<'_> {
        self.buf.as_audio_buffer_ref()
    }
}

#[cfg(test)]
mod tests {
    use crate::audio::desktop::SymphoniaSource;
    use rodio::Source;

    #[test]
    fn decodes_webm_opus_fixture() {
        let file = std::fs::File::open(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/sine_opus.webm")).unwrap();
        let src = SymphoniaSource::new(Box::new(file), Some("webm")).expect("opus webm should open");
        assert_eq!((src.channels(), src.sample_rate()), (2, 48_000));
        let samples: Vec<f32> = src.collect();
        let secs = samples.len() as f32 / (2.0 * 48_000.0);
        let peak = samples.iter().fold(0f32, |m, s| m.max(s.abs()));
        assert!((1.9..2.1).contains(&secs), "duration {secs}");
        assert!((0.07..0.11).contains(&peak), "silent output, peak {peak}");
    }
}
