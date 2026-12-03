import type { ErrorObject } from 'ajv';

/** Precompiled validator for public/story-authoring/story.schema.json (no runtime code generation). */
interface StoryValidate {
  (data: unknown): boolean;
  errors?: ErrorObject[] | null;
}

declare const validate: StoryValidate;
export default validate;
export { validate };
