import { InputDeclV12 } from "@flowdriven/sdk";

export const fillTimesheetInputs: InputDeclV12[] = [
  InputDeclV12.parse({
    id: "date",
    type: "date",
    label: "Date",
    required: true,
    default: "today",
    remember: false,
  }),
  InputDeclV12.parse({
    id: "start",
    type: "time",
    label: "Start",
    required: false,
    remember: false,
  }),
  InputDeclV12.parse({
    id: "duration",
    ask: "How long did you work?",
    type: "duration",
    label: "Duration",
    required: true,
    example: "2 hours",
    remember: false,
  }),
  InputDeclV12.parse({
    id: "customer",
    type: "text",
    label: "Customer",
    required: false,
    remember: true,
  }),
  InputDeclV12.parse({
    id: "project",
    type: "text",
    label: "Project",
    required: false,
    remember: true,
  }),
  InputDeclV12.parse({
    id: "activity",
    type: "choice",
    label: "Activity",
    required: false,
    remember: true,
    choices: [
      { key: "meeting", label: "Meeting" },
      { key: "bug_fix", label: "Bug fix" },
      { key: "feature_work", label: "Feature work" },
    ],
  }),
  InputDeclV12.parse({
    id: "did",
    ask: "What did you work on?",
    type: "longtext",
    label: "What you did",
    required: true,
    example: "built the login page",
    remember: false,
  }),
];
