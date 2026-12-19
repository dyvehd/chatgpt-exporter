// Only resolved provider images qualify. Never fetch model-supplied image tags,
// third-party source pages or redirects, and never send the ChatGPT session.
export function imageSource(image) {
  const value = image?.content_url || image?.url;
  if (typeof value !== 'string' || !value.startsWith('https://images.openai.com/')) return;
  if (URL.canParse(value)) return value;
}

const limit = 16 * 1024 * 1024;
const invalid = {status:422,stage:'validation'};
const tooLarge = {status:413,stage:'size-limit'};
function rasterType(bytes) {
  if (bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
  if (bytes.readUIntBE(0,3) === 0xffd8ff) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('latin1',0,6))) return 'image/gif';
  if (bytes.toString('latin1',0,4)==='RIFF' && bytes.toString('latin1',8,12)==='WEBP') return 'image/webp';
  if (/^ftypavi[fs]$/.test(bytes.toString('latin1',4,12))) return 'image/avif';
}

export async function downloadImage(url, request=fetch) {
  if (!imageSource({content_url:url})) return invalid;
  const signal=AbortSignal.timeout(30_000);
  try {
    const response=await request(url,{credentials:'omit',redirect:'manual',signal});
    if (response.status!==200 || Number(response.headers.get('content-length'))>limit) {
      await response.body?.cancel();
      return response.status===200 ? tooLarge : {status:response.status,stage:'download'};
    }
    if (!response.body) return invalid;
    const chunks=[];
    let size=0;
    for await (const chunk of response.body) {
      size+=chunk.length;
      if (size>limit) return tooLarge;
      chunks.push(chunk);
    }
    if (size<12) return invalid;
    const bytes=Buffer.concat(chunks,size);
    const mime=rasterType(bytes);
    return mime ? {status:200,mime,bytes} : invalid;
  } catch (error) {
    if (signal.aborted) return {status:504,stage:'download'};
    if (error instanceof TypeError) return {status:502,stage:'download'};
    throw error;
  }
}
