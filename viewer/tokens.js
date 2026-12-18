import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';

self.onmessage = ({data:{id,text}}) => {
  self.postMessage({id,count:countTokens(text,{disallowedSpecial:new Set()})});
};
