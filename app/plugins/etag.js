// ETags on rendered pages: content hash + If-None-Match → 304.
import { etag } from '../../framework/plugins/etag.js';
export default etag();