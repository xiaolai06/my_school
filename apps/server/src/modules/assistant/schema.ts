import { z, type ZodTypeAny } from '@orulink/shared';
import type { FunctionTool } from '@openai/agents';
type StrictFunctionSchema=Extract<FunctionTool['parameters'],{additionalProperties:false}>;

/** Convert current Zod inputs to a strict function shape. Business validation still runs in the adapter. */
export function functionSchema(schema: ZodTypeAny): StrictFunctionSchema {
  function convert(value: ZodTypeAny): Record<string,unknown> {
    const d=value._def;
    if(['ZodOptional','ZodDefault'].includes(d.typeName)) return {anyOf:[convert(d.innerType),{type:'null'}]};
    if(d.typeName==='ZodNullable') return {anyOf:[convert(d.innerType),{type:'null'}]};
    if(d.typeName==='ZodEffects') return convert(d.schema);
    if(d.typeName==='ZodObject') {
      const shape=value._def.shape(),properties=Object.fromEntries(Object.entries(shape).map(([key,v])=>[key,convert(v as ZodTypeAny)]));
      return {type:'object',properties,required:Object.keys(properties),additionalProperties:false};
    }
    if(d.typeName==='ZodDiscriminatedUnion'||d.typeName==='ZodUnion') return {anyOf:d.options.map(convert)};
    if(d.typeName==='ZodArray') return {type:'array',items:convert(d.type),...(d.maxLength?{maxItems:d.maxLength.value}:{})};
    if(d.typeName==='ZodTuple')return {type:'array',items:d.items.length===1?convert(d.items[0]):{anyOf:d.items.map(convert)},minItems:d.items.length,...(!d.rest?{maxItems:d.items.length}:{})};
    if(d.typeName==='ZodEnum')return {type:'string',enum:d.values};
    if(d.typeName==='ZodLiteral')return {type:typeof d.value,enum:[d.value]};
    if(d.typeName==='ZodBoolean')return {type:'boolean'};
    if(d.typeName==='ZodNumber') {
      const checks=d.checks as {kind:string;value?:number;inclusive?:boolean}[];
      return {type:checks.some(c=>c.kind==='int')?'integer':'number',...Object.fromEntries(checks.filter(c=>['min','max'].includes(c.kind)).map(c=>[c.kind==='min'?(c.inclusive===false?'exclusiveMinimum':'minimum'):(c.inclusive===false?'exclusiveMaximum':'maximum'),c.value]))};
    }
    if(d.typeName==='ZodString')return {type:'string',...(d.checks.some((c:{kind:string})=>c.kind==='datetime')?{format:'date-time',description:'UTC ISO 8601，使用 Z 结尾；如 2026-10-08T10:00:00.000Z。'}:{}),...Object.fromEntries((d.checks as {kind:string;value?:number}[]).filter(c=>['min','max'].includes(c.kind)).map(c=>[c.kind==='min'?'minLength':'maxLength',c.value]))};
    if(d.typeName==='ZodNull')return {type:'null'};
    throw new Error(`Unsupported tool parameter: ${d.typeName}`);
  }
  return convert(schema) as StrictFunctionSchema;
}

/** Strict provider schemas encode omitted optional values as null. Preserve real business nulls. */
export function decodeParameters(schema:ZodTypeAny, raw:unknown):unknown {
  const d=schema._def;
  if(raw===null&&['ZodOptional','ZodDefault'].includes(d.typeName)&&!d.innerType.isNullable())return undefined;
  if(['ZodOptional','ZodDefault','ZodNullable'].includes(d.typeName))return raw===null?raw:decodeParameters(d.innerType,raw);
  if(d.typeName==='ZodEffects')return decodeParameters(d.schema,raw);
  if(d.typeName==='ZodString'&&typeof raw==='string'&&d.checks.some((c:{kind:string})=>c.kind==='datetime')&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?[+-]\d{2}:\d{2}$/.test(raw)&&Number.isFinite(Date.parse(raw)))return new Date(raw).toISOString();
  if(d.typeName==='ZodObject'&&raw&&typeof raw==='object'&&!Array.isArray(raw)) {
    const shape=d.shape();return Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,shape[k]?decodeParameters(shape[k],v):v]).filter(([,v])=>v!==undefined));
  }
  if(d.typeName==='ZodArray'&&Array.isArray(raw))return raw.map(v=>decodeParameters(d.type,v));
  if(d.typeName==='ZodTuple'&&Array.isArray(raw))return raw.map((v,index)=>d.items[index]||d.rest?decodeParameters(d.items[index]??d.rest,v):v);
  if(d.typeName==='ZodDiscriminatedUnion'&&raw&&typeof raw==='object') {
    const chosen=d.optionsMap.get((raw as Record<string,unknown>)[d.discriminator]);return chosen?decodeParameters(chosen,raw):raw;
  }
  if(d.typeName==='ZodUnion')for(const option of d.options){const value=decodeParameters(option,raw);if(option.safeParse(value).success)return value;}
  return raw;
}
export function objectShape(schema:ZodTypeAny):Record<string,ZodTypeAny> {
  const d=schema._def;
  return d.typeName==='ZodEffects'?objectShape(d.schema):d.typeName==='ZodObject'?d.shape():{};
}
export function pickInput(schema:ZodTypeAny,record:Record<string,unknown>) {
  return Object.fromEntries(Object.keys(objectShape(schema)).filter(key=>Object.hasOwn(record,key)).map(key=>[key,record[key]]));
}
export const entityId=z.string().min(1).max(96);
export const version=z.number().int().positive();
export const referenceSchema=z.object({parameter:z.enum(['data.courseId','data.projectId','data.activityId','data.folderId','data.parentId','data.source.id','data.scope.organizationId','organizationId','courseId']),draftId:entityId}).strict();
