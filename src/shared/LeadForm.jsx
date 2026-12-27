import { useRef, useState } from 'react';
import { CAN_SEND } from './visits';
import { fill, whatsappLink } from './site';

/* Общая часть формы заявки: отправка, сообщение об ошибке, запасной путь через WhatsApp и поле-ловушка. */

/** Пределы полей — те же, что на сервере. */
export const LEAD_MAX = { name: 100, contact: 150, message: 2000 };

const EMPTY = { name: '', contact: '', message: '' };

const TEXTS = {
  ru: {
    ERROR: 'Не получилось отправить. Текст остался в форме: попробуйте ещё раз или напишите в WhatsApp.',
    NETWORK: 'Нет ответа. Проверьте интернет и попробуйте ещё раз или напишите в WhatsApp.',
    TOO_MANY: 'Слишком много заявок. Напишите, пожалуйста, в WhatsApp.',
    name: 'Напишите имя.',
    contact: 'Напишите, как с вами связаться.',
    button: 'Написать в WhatsApp',
    message: 'Здравствуйте! Меня зовут {name}. Контакт: {contact}.\n\n{message}',
  },
  kg: {
    ERROR: 'Жөнөтүлгөн жок. Текст формада калды: дагы аракет кылыңыз же WhatsAppка жазыңыз.',
    NETWORK: 'Жооп келген жок. Интернетти текшерип, дагы аракет кылыңыз же WhatsAppка жазыңыз.',
    TOO_MANY: 'Арыздар өтө көп. Сураныч, WhatsAppка жазыңыз.',
    name: 'Атыңызды жазыңыз.',
    contact: 'Сиз менен кантип байланышса болорун жазыңыз.',
    button: 'WhatsAppка жазуу',
    message: 'Саламатсызбы! Менин атым {name}. Байланыш: {contact}.\n\n{message}',
  },
  en: {
    ERROR: 'Could not send. Your text is still in the form: try again or write on WhatsApp.',
    NETWORK: 'No response. Check your connection and try again, or write on WhatsApp.',
    TOO_MANY: 'Too many requests. Please write on WhatsApp instead.',
    name: 'Please enter your name.',
    contact: 'Please tell me how to reach you.',
    button: 'Write on WhatsApp',
    message: 'Hello! My name is {name}. Contact: {contact}.\n\n{message}',
  },
};

/** send(form, website) → { ok, code, field }. status: null | sending | success | error | preview. */
export function useLeadForm(send) {
  const [form, setForm] = useState(EMPTY);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const busy = useRef(false);
  const timer = useRef(0);

  const finish = (next) => {
    setStatus(next);
    timer.current = setTimeout(() => setStatus(null), 5000);
  };

  const onSubmit = async (e) => {
    e.preventDefault();
    if (busy.current) return;
    const fields = e.currentTarget.elements;
    clearTimeout(timer.current);
    setError(null);
    if (!CAN_SEND) {
      finish('preview');
      return;
    }
    busy.current = true;
    setStatus('sending');
    const result = await send(form, fields.website.value);
    busy.current = false;
    if (result.ok) {
      setForm((current) => (current === form ? EMPTY : current)); // пока отправляли, могли начать новую
      finish('success');
      return;
    }
    setStatus('error');
    setError(result);
    if (result.field === 'name' || result.field === 'contact') document.getElementById(`cf-${result.field}`)?.focus();
  };

  /** Общие свойства поля: значение, предел длины, пометка об ошибке. */
  const field = (key) => ({
    id: `cf-${key}`,
    value: form[key],
    maxLength: LEAD_MAX[key],
    onChange: (e) => setForm({ ...form, [key]: e.target.value }),
    'aria-invalid': error?.field === key || undefined,
    'aria-describedby': error?.field === key ? 'cf-error' : undefined,
  });

  return { form, setForm, status, error, onSubmit, field };
}

/** Поле-ловушка: человек его не видит, а робот заполняет. */
export function LeadTrap() {
  return (
    <div className="lead-trap" aria-hidden="true">
      <input type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
    </div>
  );
}

/** Что пошло не так и ссылка на WhatsApp, где заявка уже набрана. */
export function LeadError({ error, form, lang }) {
  const t = TEXTS[lang] || TEXTS.ru;
  const byField = error.field === 'name' || error.field === 'contact';
  return (
    <div className="text-sm">
      <p id="cf-error" className="text-red-300">{t[byField ? error.field : error.code] || t.ERROR}</p>
      <a href={whatsappLink(fill(t.message, form).trim())} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-2 font-bold text-white">
        <i className="fa-brands fa-whatsapp text-green-400" aria-hidden="true" />
        <span className="underline underline-offset-4">{t.button}</span>
      </a>
    </div>
  );
}
