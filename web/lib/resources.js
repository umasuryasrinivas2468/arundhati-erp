// Learning resources: the rules the upload form and the server share.
export const CATEGORIES = ['Notes', 'Lectures', 'Syllabus', 'Reference'];
export const MAX_FILE = 10e6; // videos are shared as links instead

const zip = [0x50, 0x4b], ole = [0xd0, 0xcf, 0x11, 0xe0];
// extension -> [content type, first bytes]. The type is ours, never the browser's claim.
const TYPES = {
  pdf: ['application/pdf', [0x25, 0x50, 0x44, 0x46]],
  jpg: ['image/jpeg', [0xff, 0xd8]], jpeg: ['image/jpeg', [0xff, 0xd8]], png: ['image/png', [0x89, 0x50, 0x4e, 0x47]],
  doc: ['application/msword', ole], ppt: ['application/vnd.ms-powerpoint', ole],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', zip],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', zip],
};
export const ACCEPT = Object.keys(TYPES).map((e) => `.${e}`).join(',');

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Server side. Upload request -> { row, bytes } to store, or { error }.
export function checkResource(x) {
  const row = {
    title: text(x?.title, 150), category: x?.category, subject: text(x?.subject, 40), batch: text(x?.batch, 60),
    unit: text(x?.unit, 120) || null, description: text(x?.description, 2000) || null, link: text(x?.link, 500) || null, file: null,
  };
  if (!row.title || !row.subject || !row.batch) return { error: 'Title, subject and class are required' };
  if (!CATEGORIES.includes(row.category)) return { error: 'Choose a category' };
  if (row.link && !/^https?:\/\/\S+$/i.test(row.link)) return { error: 'The link must start with http:// or https://' };
  let bytes = null;
  if (x?.file) {
    const name = text(x.file.name, 120), [type, magic] = TYPES[name.split('.').pop().toLowerCase()] || [];
    const b64 = /^data:[^,]*;base64,([A-Za-z0-9+/=]+)$/.exec(x.file.dataUrl || '')?.[1];
    bytes = b64 ? Buffer.from(b64, 'base64') : null;
    if (!type || !bytes || !magic.every((m, i) => bytes[i] === m)) return { error: 'Files must be PDF, Word, PowerPoint, JPG or PNG' };
    if (bytes.length > MAX_FILE) return { error: 'The file must be under 10 MB' };
    row.file = { name, size: bytes.length, type };
  }
  if (!row.file && !row.link) return { error: 'Attach a file or add a link' };
  return { row, bytes };
}
