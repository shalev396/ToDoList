const RTL = /^[^A-Za-z\u0590-\u08ff]*[\u0590-\u08ff]/;

/** Whether a text's first letter is written from right to left. */
export const isRtl = (text: string): boolean => RTL.test(text);
