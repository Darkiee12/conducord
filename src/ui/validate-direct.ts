import { Option, Result } from "effect";
import {
  ButtonStyle,
  ComponentType,
  type ButtonComponent,
  type ChannelSelectComponent,
  type CheckboxComponent,
  type CheckboxGroupComponent,
  type ContainerComponent,
  type FileComponent,
  type FileUploadComponent,
  type LabelComponent,
  type MediaGalleryComponent,
  type MentionableSelectComponent,
  type MessageComponent,
  type RadioGroupComponent,
  type RoleSelectComponent,
  type SectionComponent,
  type SeparatorComponent,
  type StringSelectComponent,
  type TextDisplayComponent,
  type TextInputComponent,
  type ThumbnailComponent,
  type UserSelectComponent,
} from "effecord/model/message";
import type { InteractionModalCallbackData } from "effecord/rest";
import { UiValidationError } from "#errors";

const fail = (path: string, message: string): Result.Result<void, UiValidationError> =>
  Result.fail(
    new UiValidationError({
      code: "BUILDER_VALIDATION",
      path,
      limit: Option.none(),
      actual: Option.none(),
      message,
    }),
  );

const OK: Result.Result<void, UiValidationError> = Result.succeed(undefined);

const checkLength = (
  value: string,
  min: number,
  max: number,
  path: string,
  label: string,
): Result.Result<void, UiValidationError> => {
  if (value.length < min || value.length > max) {
    return fail(path, `${label} length must be between ${String(min)} and ${String(max)}.`);
  }

  return OK;
};

const checkOptionalIntRange = (
  value: number | undefined,
  min: number,
  max: number,
  path: string,
  label: string,
): Result.Result<void, UiValidationError> => {
  if (value === undefined) return OK;

  if (!Number.isInteger(value) || value < min || value > max) {
    return fail(path, `${label} must be an integer between ${String(min)} and ${String(max)}.`);
  }

  return OK;
};

const validateButton = (
  button: ButtonComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  if (button.style === ButtonStyle.enums.Premium) {
    return button.skuId >= 0n ? OK : fail(path, "Premium button requires a valid skuId.");
  }

  if (button.style === ButtonStyle.enums.Link) {
    const urlCheck = checkLength(button.url, 1, 512, path, "Button url");

    if (Result.isFailure(urlCheck)) return urlCheck;
  } else {
    const idCheck = checkLength(button.customId, 1, 100, path, "Button customId");

    if (Result.isFailure(idCheck)) return idCheck;
  }

  if (button.label !== undefined) {
    const labelCheck = checkLength(button.label, 1, 80, path, "Button label");

    if (Result.isFailure(labelCheck)) return labelCheck;
  }

  if (button.label === undefined && button.emoji === undefined) {
    return fail(path, "Button requires a label or emoji.");
  }

  return OK;
};

const validateSelectBounds = (
  customId: string,
  placeholder: string | undefined,
  minValues: number | undefined,
  maxValues: number | undefined,
  path: string,
): Result.Result<void, UiValidationError> => {
  const idCheck = checkLength(customId, 1, 100, path, "Select customId");

  if (Result.isFailure(idCheck)) return idCheck;

  if (placeholder !== undefined) {
    const phCheck = checkLength(placeholder, 0, 150, path, "Select placeholder");

    if (Result.isFailure(phCheck)) return phCheck;
  }

  const minCheck = checkOptionalIntRange(minValues, 0, 25, path, "Select minValues");

  if (Result.isFailure(minCheck)) return minCheck;

  const maxCheck = checkOptionalIntRange(maxValues, 1, 25, path, "Select maxValues");

  if (Result.isFailure(maxCheck)) return maxCheck;

  if (minValues !== undefined && maxValues !== undefined && minValues > maxValues) {
    return fail(path, "Select minValues cannot exceed maxValues.");
  }

  return OK;
};

const validateStringSelect = (
  select: StringSelectComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  const base = validateSelectBounds(
    select.customId,
    select.placeholder,
    select.minValues,
    select.maxValues,
    path,
  );

  if (Result.isFailure(base)) return base;

  if (select.options.length < 1 || select.options.length > 25) {
    return fail(path, "StringSelect requires between 1 and 25 options.");
  }

  for (let i = 0; i < select.options.length; i += 1) {
    const opt = select.options[i];

    if (opt === undefined) continue;
    const labelCheck = checkLength(opt.label, 1, 100, path, "Select option label");

    if (Result.isFailure(labelCheck)) return labelCheck;
    const valueCheck = checkLength(opt.value, 1, 100, path, "Select option value");

    if (Result.isFailure(valueCheck)) return valueCheck;

    if (opt.description !== undefined) {
      const descCheck = checkLength(opt.description, 0, 100, path, "Select option description");

      if (Result.isFailure(descCheck)) return descCheck;
    }
  }

  return OK;
};

const validateEntitySelect = (
  select:
    | UserSelectComponent
    | RoleSelectComponent
    | MentionableSelectComponent
    | ChannelSelectComponent,
  path: string,
): Result.Result<void, UiValidationError> =>
  validateSelectBounds(
    select.customId,
    select.placeholder,
    select.minValues,
    select.maxValues,
    path,
  );

const validateTextInput = (
  input: TextInputComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  const idCheck = checkLength(input.customId, 1, 100, path, "TextInput customId");

  if (Result.isFailure(idCheck)) return idCheck;

  if (input.placeholder !== undefined) {
    const phCheck = checkLength(input.placeholder, 0, 100, path, "TextInput placeholder");

    if (Result.isFailure(phCheck)) return phCheck;
  }

  if (input.value !== undefined) {
    const valCheck = checkLength(input.value, 0, 4000, path, "TextInput value");

    if (Result.isFailure(valCheck)) return valCheck;
  }

  const minCheck = checkOptionalIntRange(input.minLength, 0, 4000, path, "TextInput minLength");

  if (Result.isFailure(minCheck)) return minCheck;

  const maxCheck = checkOptionalIntRange(input.maxLength, 1, 4000, path, "TextInput maxLength");

  if (Result.isFailure(maxCheck)) return maxCheck;

  if (
    input.minLength !== undefined &&
    input.maxLength !== undefined &&
    input.minLength > input.maxLength
  ) {
    return fail(path, "TextInput minLength cannot exceed maxLength.");
  }

  return OK;
};

const validateTextDisplay = (
  display: TextDisplayComponent,
  path: string,
): Result.Result<void, UiValidationError> =>
  checkLength(display.content, 1, 4000, path, "TextDisplay content");

const validateThumbnail = (
  thumb: ThumbnailComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  if (thumb.media.url.length === 0) {
    return fail(path, "Thumbnail media url cannot be empty.");
  }

  if (thumb.description !== undefined && thumb.description !== null) {
    const descCheck = checkLength(thumb.description, 0, 1024, path, "Thumbnail description");

    if (Result.isFailure(descCheck)) return descCheck;
  }

  return OK;
};

const validateActionRow = (
  row: { readonly components: ReadonlyArray<MessageComponent | TextInputComponent> },
  path: string,
): Result.Result<void, UiValidationError> => {
  if (row.components.length < 1 || row.components.length > 5) {
    return fail(path, "ActionRow requires between 1 and 5 components.");
  }

  for (let i = 0; i < row.components.length; i += 1) {
    const child = row.components[i];

    if (child === undefined) continue;
    const res = validateMessageComponentDirect(child, path);

    if (Result.isFailure(res)) return res;
  }

  return OK;
};

const validateSection = (
  section: SectionComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  if (section.components.length < 1 || section.components.length > 3) {
    return fail(path, "Section requires between 1 and 3 TextDisplay components.");
  }

  for (let i = 0; i < section.components.length; i += 1) {
    const child = section.components[i];

    if (child === undefined) continue;
    const res = validateTextDisplay(child, path);

    if (Result.isFailure(res)) return res;
  }

  return section.accessory.type === ComponentType.enums.Thumbnail
    ? validateThumbnail(section.accessory, path)
    : validateButton(section.accessory, path);
};

const validateMediaGallery = (
  gallery: MediaGalleryComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  if (gallery.items.length < 1 || gallery.items.length > 10) {
    return fail(path, "MediaGallery requires between 1 and 10 items.");
  }

  for (let i = 0; i < gallery.items.length; i += 1) {
    const item = gallery.items[i];

    if (item === undefined) continue;

    if (item.media.url.length === 0) {
      return fail(path, "MediaGallery item url cannot be empty.");
    }

    if (item.description !== undefined && item.description !== null) {
      const descCheck = checkLength(item.description, 0, 1024, path, "MediaGallery description");

      if (Result.isFailure(descCheck)) return descCheck;
    }
  }

  return OK;
};

const validateFile = (file: FileComponent, path: string): Result.Result<void, UiValidationError> =>
  file.file.url.length > 0 ? OK : fail(path, "File url cannot be empty.");

const validateSeparator = (
  _separator: SeparatorComponent,
  _path: string,
): Result.Result<void, UiValidationError> => OK;

const validateContainer = (
  container: ContainerComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  if (container.accentColor !== undefined && container.accentColor !== null) {
    const colorCheck = checkOptionalIntRange(
      container.accentColor,
      0,
      0xffffff,
      path,
      "Container accentColor",
    );

    if (Result.isFailure(colorCheck)) return colorCheck;
  }

  for (let i = 0; i < container.components.length; i += 1) {
    const child = container.components[i];

    if (child === undefined) continue;
    const res = validateMessageComponentDirect(child, path);

    if (Result.isFailure(res)) return res;
  }

  return OK;
};

const validateMessageComponentDirect = (
  component: MessageComponent | TextInputComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  switch (component.type) {
    case ComponentType.enums.ActionRow:
      return validateActionRow(component, path);
    case ComponentType.enums.Button:
      return validateButton(component, path);
    case ComponentType.enums.StringSelect:
      return validateStringSelect(component, path);
    case ComponentType.enums.UserSelect:
    case ComponentType.enums.RoleSelect:
    case ComponentType.enums.MentionableSelect:
    case ComponentType.enums.ChannelSelect:
      return validateEntitySelect(component, path);
    case ComponentType.enums.TextInput:
      return validateTextInput(component, path);
    case ComponentType.enums.Section:
      return validateSection(component, path);
    case ComponentType.enums.TextDisplay:
      return validateTextDisplay(component, path);
    case ComponentType.enums.Thumbnail:
      return validateThumbnail(component, path);
    case ComponentType.enums.MediaGallery:
      return validateMediaGallery(component, path);
    case ComponentType.enums.File:
      return validateFile(component, path);
    case ComponentType.enums.Separator:
      return validateSeparator(component, path);
    case ComponentType.enums.Container:
      return validateContainer(component, path);
    default:
      return OK;
  }
};

export const validateMessageComponentsDirect = (
  components: ReadonlyArray<MessageComponent>,
): Result.Result<void, UiValidationError> => {
  for (let i = 0; i < components.length; i += 1) {
    const component = components[i];

    if (component === undefined) continue;
    const res = validateMessageComponentDirect(component, "components");

    if (Result.isFailure(res)) return res;
  }

  return OK;
};

const validateFileUpload = (
  upload: FileUploadComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  const idCheck = checkLength(upload.customId, 1, 100, path, "FileUpload customId");

  if (Result.isFailure(idCheck)) return idCheck;
  const minCheck = checkOptionalIntRange(upload.minValues, 0, 10, path, "FileUpload minValues");

  if (Result.isFailure(minCheck)) return minCheck;
  const maxCheck = checkOptionalIntRange(upload.maxValues, 1, 10, path, "FileUpload maxValues");

  if (Result.isFailure(maxCheck)) return maxCheck;

  if (
    upload.minValues !== undefined &&
    upload.maxValues !== undefined &&
    upload.minValues > upload.maxValues
  ) {
    return fail(path, "FileUpload minValues cannot exceed maxValues.");
  }

  return OK;
};

const validateRadioGroup = (
  radio: RadioGroupComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  const idCheck = checkLength(radio.customId, 1, 100, path, "RadioGroup customId");

  if (Result.isFailure(idCheck)) return idCheck;

  if (radio.options.length < 2 || radio.options.length > 10) {
    return fail(path, "RadioGroup requires between 2 and 10 options.");
  }

  for (let i = 0; i < radio.options.length; i += 1) {
    const opt = radio.options[i];

    if (opt === undefined) continue;
    const labelCheck = checkLength(opt.label, 1, 100, path, "RadioGroup option label");

    if (Result.isFailure(labelCheck)) return labelCheck;
    const valCheck = checkLength(opt.value, 1, 100, path, "RadioGroup option value");

    if (Result.isFailure(valCheck)) return valCheck;

    if (opt.description !== undefined) {
      const descCheck = checkLength(opt.description, 0, 100, path, "RadioGroup option description");

      if (Result.isFailure(descCheck)) return descCheck;
    }
  }

  return OK;
};

const validateCheckboxGroup = (
  group: CheckboxGroupComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  const idCheck = checkLength(group.customId, 1, 100, path, "CheckboxGroup customId");

  if (Result.isFailure(idCheck)) return idCheck;

  if (group.options.length < 1 || group.options.length > 10) {
    return fail(path, "CheckboxGroup requires between 1 and 10 options.");
  }

  const minCheck = checkOptionalIntRange(group.minValues, 0, 10, path, "CheckboxGroup minValues");

  if (Result.isFailure(minCheck)) return minCheck;
  const maxCheck = checkOptionalIntRange(group.maxValues, 1, 10, path, "CheckboxGroup maxValues");

  if (Result.isFailure(maxCheck)) return maxCheck;

  if (
    group.minValues !== undefined &&
    group.maxValues !== undefined &&
    group.minValues > group.maxValues
  ) {
    return fail(path, "CheckboxGroup minValues cannot exceed maxValues.");
  }

  for (let i = 0; i < group.options.length; i += 1) {
    const opt = group.options[i];

    if (opt === undefined) continue;
    const labelCheck = checkLength(opt.label, 1, 100, path, "CheckboxGroup option label");

    if (Result.isFailure(labelCheck)) return labelCheck;
    const valCheck = checkLength(opt.value, 1, 100, path, "CheckboxGroup option value");

    if (Result.isFailure(valCheck)) return valCheck;

    if (opt.description !== undefined) {
      const descCheck = checkLength(
        opt.description,
        0,
        100,
        path,
        "CheckboxGroup option description",
      );

      if (Result.isFailure(descCheck)) return descCheck;
    }
  }

  return OK;
};

const validateCheckbox = (
  checkbox: CheckboxComponent,
  path: string,
): Result.Result<void, UiValidationError> =>
  checkLength(checkbox.customId, 1, 100, path, "Checkbox customId");

const validateLabel = (
  label: LabelComponent,
  path: string,
): Result.Result<void, UiValidationError> => {
  const labelCheck = checkLength(label.label, 1, 45, path, "Label label");

  if (Result.isFailure(labelCheck)) return labelCheck;

  if (label.description !== undefined) {
    const descCheck = checkLength(label.description, 0, 100, path, "Label description");

    if (Result.isFailure(descCheck)) return descCheck;
  }

  return validateModalChild(label.component, path);
};

const validateModalChild = (
  component: InteractionModalCallbackData["components"][number] | LabelComponent["component"],
  path: string,
): Result.Result<void, UiValidationError> => {
  switch (component.type) {
    case ComponentType.enums.ActionRow:
      return validateActionRow(component, path);
    case ComponentType.enums.Label:
      return validateLabel(component, path);
    case ComponentType.enums.TextDisplay:
      return validateTextDisplay(component, path);
    case ComponentType.enums.TextInput:
      return validateTextInput(component, path);
    case ComponentType.enums.StringSelect:
      return validateStringSelect(component, path);
    case ComponentType.enums.UserSelect:
    case ComponentType.enums.RoleSelect:
    case ComponentType.enums.MentionableSelect:
    case ComponentType.enums.ChannelSelect:
      return validateEntitySelect(component, path);
    case ComponentType.enums.FileUpload:
      return validateFileUpload(component, path);
    case ComponentType.enums.RadioGroup:
      return validateRadioGroup(component, path);
    case ComponentType.enums.CheckboxGroup:
      return validateCheckboxGroup(component, path);
    case ComponentType.enums.Checkbox:
      return validateCheckbox(component, path);
    default:
      return OK;
  }
};

export const validateModalDataDirect = (
  modal: InteractionModalCallbackData,
): Result.Result<void, UiValidationError> => {
  const idCheck = checkLength(modal.customId, 1, 100, "Modal", "Modal customId");

  if (Result.isFailure(idCheck)) return idCheck;

  const titleCheck = checkLength(modal.title, 1, 45, "Modal", "Modal title");

  if (Result.isFailure(titleCheck)) return titleCheck;

  if (modal.components.length < 1 || modal.components.length > 5) {
    return fail("Modal", "Modal requires between 1 and 5 components.");
  }

  for (let i = 0; i < modal.components.length; i += 1) {
    const component = modal.components[i];

    if (component === undefined) continue;
    const res = validateModalChild(component, "Modal");

    if (Result.isFailure(res)) return res;
  }

  return OK;
};
