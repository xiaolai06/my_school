import { z } from './zod.js';
export const ORGANIZATION_COLORS = ['#347cf0','#168c91','#268b78','#4b8b45','#899b38','#c28b32','#d47543','#c35b55','#b95879','#a15dba','#885fc8','#5d6bce','#3b89bc','#496783','#6c687e','#9b775c','#56766e','#8a6375'] as const;
export const ORGANIZATION_LOGO_SYMBOLS = ['compass','mountain','camera','leaf','music','code','book','star','heart','planet','palette','sun'] as const;
const text=(max:number)=>z.string().trim().max(max);
const mediaId=z.string().min(1).max(96).nullable().default(null);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value,'日期无效');
export const organizationBrandFields = {
  tagline:text(100).default(''), foundedOn:date.nullable().default(null), meetingLocation:text(200).default(''), contactNote:text(200).default(''),
  joinMode:z.enum(['invite_only','approval']).default('invite_only'), recruitmentNote:text(2000).default(''),
  logoKind:z.enum(['monogram','symbol','image']).default('monogram'), logoText:text(4).default(''), logoSymbol:z.enum(ORGANIZATION_LOGO_SYMBOLS).default('compass'),
  logoMediaId:mediaId, coverMediaId:mediaId, galleryMediaIds:z.array(z.string().min(1).max(96)).max(6).default([]).refine(ids=>new Set(ids).size===ids.length,'组织相册不能有重复图片'),
};
export type OrganizationLogoSymbol=typeof ORGANIZATION_LOGO_SYMBOLS[number];
