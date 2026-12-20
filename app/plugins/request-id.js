// One ID per request: generated in middleware, attached to the response.
import { requestId } from '../../framework/plugins/request-id.js';
export default requestId();