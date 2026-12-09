// Convert microphone recordings to actual Ogg/Opus, never just rename WebM.
const ascii = (value: string) => new TextEncoder().encode(value);

function oggPage(packet: Uint8Array, serial: number, sequence: number, granule: number, flags: number): Uint8Array {
  const segments = Math.floor(packet.length / 255) + 1;
  if (segments > 255) throw new Error("Pacote de áudio muito grande");
  const page = new Uint8Array(27 + segments + packet.length);
  const view = new DataView(page.buffer);
  page.set(ascii("OggS")); page[5] = flags;
  view.setUint32(6, granule >>> 0, true); view.setUint32(10, Math.floor(granule / 4294967296), true);
  view.setUint32(14, serial, true); view.setUint32(18, sequence, true);
  page[26] = segments;
  for (let i = 0; i < segments; i++) page[27+i] = Math.min(255, packet.length - i*255);
  page.set(packet, 27+segments);
  let crc = 0;
  for (const byte of page) {
    crc ^= byte << 24;
    for (let i=0;i<8;i++) crc = ((crc << 1) ^ ((crc & 0x80000000) ? 0x04c11db7 : 0)) >>> 0;
  }
  view.setUint32(22, crc, true);
  return page;
}

export async function whatsappAudio(blob: Blob): Promise<{file: Blob; ext: string}> {
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (String.fromCharCode(...bytes.slice(0,4)) === "OggS") return {file: new Blob([blob], {type:"audio/ogg"}),ext:"ogg"};
  if (String.fromCharCode(...bytes.slice(0,3)) === "ID3" || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 6) !== 0)) return {file:new Blob([blob],{type:"audio/mpeg"}),ext:"mp3"};
  const Encoder = (globalThis as any).AudioEncoder;
  const Frame = (globalThis as any).AudioData;
  if (!Encoder || !Frame) throw new Error("Seu navegador não suporta a conversão de áudio. Envie um arquivo MP3 ou OGG.");
  const context = new AudioContext({sampleRate:48000});
  let decoded: AudioBuffer;
  try { decoded = await context.decodeAudioData(await blob.arrayBuffer()); }
  finally { await context.close(); }
  if (!decoded.length || decoded.duration > 300) throw new Error("Grave um áudio de até 5 minutos.");
  const rate = 48000;
  const frames = Math.ceil(decoded.duration * rate);
  const offline = new OfflineAudioContext(1, frames, rate);
  const source = offline.createBufferSource(); source.buffer = decoded; source.connect(offline.destination); source.start();
  const pcm = (await offline.startRendering()).getChannelData(0);
  const config = {codec:"opus",sampleRate:rate,numberOfChannels:1,bitrate:32000,opus:{frameDuration:20000}};
  if (!(await Encoder.isConfigSupported(config)).supported) throw new Error("Conversão Opus indisponível neste navegador.");
  const packets: Uint8Array[] = [];
  let failure: Error | null = null;
  let head: Uint8Array | null = null;
  const encoder = new Encoder({output(chunk:any, meta:any) {
    const packet = new Uint8Array(chunk.byteLength); chunk.copyTo(packet); packets.push(packet);
    const description = meta?.decoderConfig?.description;
    if (description) {const h = new Uint8Array(description); if (String.fromCharCode(...h.slice(0,8)) === "OpusHead") head = h.slice();}
  },error(e:Error){failure=e;}});
  try {
    encoder.configure(config);
    // Pad at the end for the encoder lookahead; final granule trims the padding.
    const count = Math.ceil((frames+960)/960);
    for (let i=0;i<count;i++) {
      const samples = new Float32Array(960); samples.set(pcm.subarray(i*960,(i+1)*960));
      const frame = new Frame({format:"f32-planar",sampleRate:rate,numberOfFrames:960,numberOfChannels:1,timestamp:i*20000,data:samples});
      try {encoder.encode(frame);} finally {frame.close();}
      if (encoder.encodeQueueSize>32) await encoder.flush();
      if (failure) throw failure;
    }
    await encoder.flush();
    if (failure) throw failure;
  } finally {if(encoder.state!=="closed") encoder.close();}
  if (!packets.length) throw new Error("Não foi possível converter a gravação.");
  const header: Uint8Array = head || new Uint8Array(19);
  if (!head) {header.set(ascii("OpusHead"));header[8]=1;header[9]=1;const dv=new DataView(header.buffer);dv.setUint16(10,312,true);dv.setUint32(12,rate,true);}
  const preSkip=new DataView(header.buffer,header.byteOffset,header.byteLength).getUint16(10,true);
  const tags=new Uint8Array(16);tags.set(ascii("OpusTags"));
  const serial=crypto.getRandomValues(new Uint32Array(1))[0];
  const pages=[oggPage(header,serial,0,0,2),oggPage(tags,serial,1,0,0)];
  const finalGranule=frames+preSkip;
  const requiredPackets=Math.ceil(finalGranule/960);
  if (packets.length<requiredPackets) throw new Error("Gravação incompleta após conversão.");
  for(let i=0;i<requiredPackets;i++){
    const end=Math.min((i+1)*960,finalGranule);
    pages.push(oggPage(packets[i],serial,i+2,end,i===requiredPackets-1?4:0));
  }
  return {file:new Blob(pages.map(p=>p.buffer as ArrayBuffer),{type:"audio/ogg"}),ext:"ogg"};
}
