import { defineStrings } from "../i18n";

/** Paseo's sidebar, screen titles, Command Center and slash commands. */
export const navStrings = defineStrings({
  resources: {
    en: {
      pluginName: "Prompt Enhancer",
      bots: "Bots",
      backToBots: "Back to Bots",
      routines: "Routines",
      screens: {
        chat: "Chat",
        botSettings: "Bot settings",
        library: "Skills & Tools",
        teams: "Team map",
        projects: "Prompt Architect",
      },
      commands: {
        openBots: "Open Bots",
        newBot: "New bot",
        openProjectArchitect: "Open Prompt Architect",
        manageProjectArchitects: "Prompt Architect settings",
      },
      newWorkspace: {
        enableProjectArchitect: "Enable Prompt Architect",
        projectArchitectEnabled: "Prompt Architect enabled",
      },
      learn: {
        description: "Save what the bot just did as a skill",
        argumentHint: "[what to focus on]",
        onlyBotChats: "/learn works in bot chats.",
      },
    },
    "zh-CN": {
      pluginName: "提示词优化",
      bots: "机器人",
      backToBots: "返回机器人",
      routines: "例行任务",
      screens: {
        chat: "聊天",
        botSettings: "机器人设置",
        library: "技能与工具",
        teams: "团队图",
        projects: "需求架构师",
      },
      commands: {
        openBots: "打开机器人",
        newBot: "新建机器人",
        openProjectArchitect: "打开项目需求架构师",
        manageProjectArchitects: "项目需求架构师设置",
      },
      newWorkspace: {
        enableProjectArchitect: "启用项目需求架构师",
        projectArchitectEnabled: "项目需求架构师已启用",
      },
      learn: {
        description: "把机器人刚才做的事保存为技能",
        argumentHint: "[重点关注的内容]",
        onlyBotChats: "/learn 只能在机器人聊天中使用。",
      },
    },
  },
});
