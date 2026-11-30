#pragma once

// Small, dependency-free diagnostic log for the redirect DLL. The launcher
// sets OGFN_REDIRECT_LOG to a file inside its own log directory; when the
// variable is absent the DLL stays silent.
#include <Windows.h>
#include <cstdio>
#include <cstdlib>
#include <string>

inline std::wstring RedirectWidePath(const char* utf8)
{
	if (!utf8 || !*utf8) return {};
	const int length = MultiByteToWideChar(CP_UTF8, 0, utf8, -1, nullptr, 0);
	if (length <= 1) return {};
	std::wstring wide(static_cast<size_t>(length), L'\0');
	MultiByteToWideChar(CP_UTF8, 0, utf8, -1, wide.data(), length);
	return wide;
}

inline void RedirectLog(const std::string& message)
{
	const char* path = std::getenv("OGFN_REDIRECT_LOG");
	if (!path || !*path) return;

	const std::wstring wide = RedirectWidePath(path);
	if (wide.empty()) return;

	HANDLE file = CreateFileW(
		wide.c_str(),
		FILE_APPEND_DATA,
		FILE_SHARE_READ | FILE_SHARE_WRITE,
		nullptr,
		OPEN_ALWAYS,
		FILE_ATTRIBUTE_NORMAL,
		nullptr);
	if (file == INVALID_HANDLE_VALUE) return;

	SYSTEMTIME now{};
	GetLocalTime(&now);
	char line[4096];
	const int written = std::snprintf(
		line,
		sizeof(line),
		"%04u-%02u-%02u %02u:%02u:%02u.%03u [redirect:%lu] %s\r\n",
		now.wYear,
		now.wMonth,
		now.wDay,
		now.wHour,
		now.wMinute,
		now.wSecond,
		now.wMilliseconds,
		static_cast<unsigned long>(GetCurrentProcessId()),
		message.c_str());
	if (written > 0)
	{
		DWORD ignored = 0;
		WriteFile(file, line, static_cast<DWORD>(written), &ignored, nullptr);
	}
	CloseHandle(file);
}
