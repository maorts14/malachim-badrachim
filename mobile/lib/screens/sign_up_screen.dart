import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import 'package:rescue_app/domain/services/auth_service.dart';
import 'package:rescue_app/domain/services/api/rest_api_models.dart';

class SignUpScreen extends StatefulWidget {
  const SignUpScreen({super.key, this.signUp});

  final Future<void> Function(String email, String password)? signUp;

  @override
  State<SignUpScreen> createState() => _SignUpScreenState();
}

class _SignUpScreenState extends State<SignUpScreen> {
  final _formKey = GlobalKey<FormState>();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  final _confirmPasswordController = TextEditingController();

  bool _isLoading = false;
  bool _obscurePassword = true;
  bool _obscureConfirmPassword = true;
  String? _errorMessage;

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    _confirmPasswordController.dispose();
    super.dispose();
  }

  Future<void> _signUp() async {
    if (!_formKey.currentState!.validate()) {
      return;
    }

    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final String email = _emailController.text.trim();
      final String password = _passwordController.text;
      if (widget.signUp != null) {
        await widget.signUp!(email, password);
      } else {
        await AuthService().signUp(email: email, password: password);
      }

      if (!mounted) {
        return;
      }
      context.pop();
    } on RegistrationException catch (error) {
      if (mounted) {
        setState(() {
          _errorMessage = switch (error.failure) {
            RegistrationFailure.duplicateEmail =>
              'כבר קיים חשבון עם כתובת האימייל הזאת. אפשר לנסות להתחבר.',
            RegistrationFailure.invalidEmail =>
              'כתובת האימייל אינה תקינה. יש לבדוק ולנסות שוב.',
            RegistrationFailure.invalidPassword =>
              'הסיסמה אינה תקינה. יש לבדוק ולנסות שוב.',
            RegistrationFailure.network =>
              'לא ניתן להתחבר לשרת. יש לבדוק את החיבור ולנסות שוב.',
            RegistrationFailure.unavailable =>
              'לא ניתן להירשם כרגע. יש לנסות שוב מאוחר יותר.',
            RegistrationFailure.invalidInput =>
              'לא ניתן להירשם עם הפרטים שהוזנו. יש לבדוק ולנסות שוב.',
          };
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _errorMessage = 'שגיאה בלתי צפויה. נסה שוב.';
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('הרשמה')),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Form(
                key: _formKey,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const Text(
                      'יצירת חשבון',
                      style: TextStyle(
                        fontSize: 28,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                    const SizedBox(height: 20),
                    TextFormField(
                      controller: _emailController,
                      keyboardType: TextInputType.emailAddress,
                      textCapitalization: TextCapitalization.none,
                      autocorrect: false,
                      enableSuggestions: false,
                      decoration: const InputDecoration(
                        labelText: 'אימייל',
                        border: OutlineInputBorder(),
                      ),
                      validator: (value) {
                        final text = value?.trim() ?? '';
                        if (text.isEmpty) {
                          return 'יש להזין אימייל';
                        }
                        if (!text.contains('@')) {
                          return 'יש להזין אימייל תקין';
                        }
                        return null;
                      },
                    ),
                    const SizedBox(height: 12),
                    TextFormField(
                      controller: _passwordController,
                      obscureText: _obscurePassword,
                      decoration: InputDecoration(
                        labelText: 'סיסמה',
                        border: OutlineInputBorder(),
                        suffixIcon: IconButton(
                          onPressed: () {
                            setState(() {
                              _obscurePassword = !_obscurePassword;
                            });
                          },
                          icon: Icon(
                            _obscurePassword
                                ? Icons.visibility_off
                                : Icons.visibility,
                          ),
                        ),
                      ),
                      validator: (value) {
                        final text = value ?? '';
                        if (text.isEmpty) {
                          return 'יש להזין סיסמה';
                        }
                        if (text.length < 8) {
                          return 'לפחות 8 תווים';
                        }
                        return null;
                      },
                    ),
                    const SizedBox(height: 12),
                    TextFormField(
                      controller: _confirmPasswordController,
                      obscureText: _obscureConfirmPassword,
                      decoration: InputDecoration(
                        labelText: 'אימות סיסמה',
                        border: OutlineInputBorder(),
                        suffixIcon: IconButton(
                          onPressed: () {
                            setState(() {
                              _obscureConfirmPassword =
                                  !_obscureConfirmPassword;
                            });
                          },
                          icon: Icon(
                            _obscureConfirmPassword
                                ? Icons.visibility_off
                                : Icons.visibility,
                          ),
                        ),
                      ),
                      validator: (value) {
                        if ((value ?? '').isEmpty) {
                          return 'יש לאמת סיסמה';
                        }
                        if (value != _passwordController.text) {
                          return 'הסיסמאות אינן תואמות';
                        }
                        return null;
                      },
                    ),
                    if (_errorMessage != null) ...[
                      const SizedBox(height: 12),
                      Text(
                        _errorMessage!,
                        style: TextStyle(
                            color: Theme.of(context).colorScheme.error),
                      ),
                    ],
                    const SizedBox(height: 16),
                    SizedBox(
                      height: 48,
                      child: FilledButton(
                        onPressed: _isLoading ? null : _signUp,
                        child: _isLoading
                            ? const SizedBox(
                                width: 20,
                                height: 20,
                                child:
                                    CircularProgressIndicator(strokeWidth: 2),
                              )
                            : const Text('יצירת חשבון'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
