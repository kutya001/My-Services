import { postLead, startVisits } from './shared/visits';

export { setVisitLang, trackAct } from './shared/visits';

export const startVisitTracking = () => startVisits('services');

export const sendLead = (form, website) => postLead('services', form, website);
