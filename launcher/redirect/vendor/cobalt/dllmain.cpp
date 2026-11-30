// Derived from Cobalt (https://github.com/Milxnor/Cobalt), BSD-3-Clause,
// Copyright (c) 2023 Milxnor. See LICENSE and NOTICE.md.
//
// Changes from upstream:
//   * VEH hooking only (Memcury); the Detours/MinHook paths and the optional
//     exit hooks were removed so the DLL builds without MSVC or Detours.
//   * The backend host and port are read from OGFN_REDIRECT_HOST and
//     OGFN_REDIRECT_PORT at runtime.
//   * Diagnostics go to OGFN_REDIRECT_LOG instead of a console window.

#include <Windows.h>
#include <cstring>
#include <string>

#include "curlhook.h"
#include "redirect-log.h"

namespace
{
	HANDLE g_readyEvent = nullptr;
	uintptr_t g_curlEntry = 0;

	// A single-byte INT3 at curl_easy_setopt's entry. Unlike a PAGE_GUARD hook
	// this cannot be raced: the breakpoint byte stays in place for every call,
	// so two threads calling curl at once still both trap.
	LONG CALLBACK HandleCurlBreakpoint(EXCEPTION_POINTERS* info)
	{
		if (info->ExceptionRecord->ExceptionCode == EXCEPTION_BREAKPOINT
			&& reinterpret_cast<uintptr_t>(info->ExceptionRecord->ExceptionAddress) == g_curlEntry)
		{
			info->ContextRecord->Rip = reinterpret_cast<uintptr_t>(&CurlEasySetOptDetour);
			return EXCEPTION_CONTINUE_EXECUTION;
		}
		return EXCEPTION_CONTINUE_SEARCH;
	}

	constexpr const char* kCurlEasySetOptSignature =
		"89 54 24 10 4C 89 44 24 18 4C 89 4C 24 20 48 83 EC 28 48 85 C9 75 08 8D 41 2B 48 83 C4 28 C3 4C";

	constexpr const char* kCurlSetOptSignatures[] = {
		"48 89 5C 24 08 48 89 6C 24 10 48 89 74 24 18 57 48 83 EC 30 33 ED 49 8B F0 48 8B D9",
		"48 89 5C 24 08 48 89 6C 24 10 56 57 41 56 48 83 EC 50 33 ED 49 8B F0 8B DA 48 8B F9",
		"48 89 5C 24 ? 55 56 57 41 56 41 57 48 83 EC 50 33 DB 49 8B F0 48 8B F9 8B EB 81 FA",
	};

	uintptr_t FindWithRetry(const char* signature, int attempts = 150)
	{
		uintptr_t address = sigscan(signature);
		for (int attempt = 0; !address && attempt < attempts; ++attempt)
		{
			Sleep(200);
			address = sigscan(signature);
		}
		return address;
	}

	uintptr_t FindCurlSetOpt()
	{
		for (const char* signature : kCurlSetOptSignatures)
		{
			const uintptr_t address = FindWithRetry(signature, 5);
			if (address) return address;
		}
		return 0;
	}

	bool InstallCurlHook()
	{
		const uintptr_t target = FindWithRetry(kCurlEasySetOptSignature);
		if (!target)
		{
			RedirectLog("curl hook target not found; client requests will not be redirected");
			return false;
		}

		// The detour forwards untouched options through curl_easy_setopt's
		// va_list variant. Without it every forwarded option would call null.
		const uintptr_t setOpt = FindCurlSetOpt();
		if (!setOpt)
		{
			RedirectLog("curl_easy_setopt not found; refusing to install an unsafe hook");
			return false;
		}

		char location[128];
		std::snprintf(
			location,
			sizeof(location),
			"easy=0x%llx setopt=0x%llx",
			static_cast<unsigned long long>(target),
			static_cast<unsigned long long>(setOpt));
		RedirectLog(std::string("curl functions ") + location);

		CurlEasySetOpt = reinterpret_cast<decltype(CurlEasySetOpt)>(target);
		CurlSetOpt = reinterpret_cast<decltype(CurlSetOpt)>(setOpt);
		g_curlEntry = target;

		if (!Memcury::VEHHook::Init())
		{
			RedirectLog("VEH initialisation failed");
			return false;
		}

		if (!Memcury::VEHHook::AddHook(reinterpret_cast<void*>(target), reinterpret_cast<void*>(&CurlEasySetOptDetour)))
		{
			RedirectLog("VEH hook installation failed");
			return false;
		}

		RedirectLog("curl hook installed");
		return true;
	}

	DWORD WINAPI Main(LPVOID)
	{
		RedirectLog("redirect starting");
		RedirectLog("backend http://" + RedirectHost() + ":" + RedirectPort());

		InstallCurlHook();
		if (g_readyEvent) SetEvent(g_readyEvent);
		return 0;
	}
}

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID)
{
	if (reason == DLL_PROCESS_ATTACH)
	{
		DisableThreadLibraryCalls(module);
		g_readyEvent = CreateEventW(nullptr, TRUE, FALSE, L"Local\\OGFN_RedirectReady");
		CreateThread(nullptr, 0, Main, nullptr, 0, nullptr);
	}
	else if (reason == DLL_PROCESS_DETACH && g_readyEvent)
	{
		CloseHandle(g_readyEvent);
		g_readyEvent = nullptr;
	}
	return TRUE;
}
